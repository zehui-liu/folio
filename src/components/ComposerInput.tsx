/*
 * Copyright 2026 Folio contributors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "./Icon";
import { tr } from "../i18n";
import type { SlashCommandInfo } from "../types";

export type ComposerHandle = {
  setText: (value: string) => void;
  insertBlock: (value: string) => void;
  insertMention: (path: string) => void;
  getText: () => string;
  focus: () => void;
};

type Props = {
  sessionId: string;
  cwd?: string | null;
  initialText: string;
  slashCommands: SlashCommandInfo[];
  running: boolean;
  stopping: boolean;
  retryText?: string | null;
  promptPickerOpen: boolean;
  reduceMotion?: boolean;
  left: ReactNode;
  onSend: (text: string, steer: boolean) => boolean;
  onStop: () => void;
  onDraftChange: (sessionId: string, text: string) => void;
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onAttach: () => void;
  onTogglePromptPicker: () => void;
  onSlashQueryActive?: (active: boolean) => void;
};

export const ComposerInput = forwardRef<ComposerHandle, Props>(
  function ComposerInput(
    {
      sessionId,
      cwd,
      initialText,
      slashCommands,
      running,
      stopping,
      retryText,
      promptPickerOpen,
      reduceMotion,
      left,
      onSend,
      onStop,
      onDraftChange,
      onPaste,
      onAttach,
      onTogglePromptPicker,
      onSlashQueryActive,
    },
    ref,
  ) {
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const textRef = useRef(initialText);
    const sendButtonRef = useRef<HTMLButtonElement>(null);
    const onSendRef = useRef(onSend);
    const onStopRef = useRef(onStop);
    const onDraftChangeRef = useRef(onDraftChange);
    const onPasteRef = useRef(onPaste);
    const onAttachRef = useRef(onAttach);
    const onTogglePromptPickerRef = useRef(onTogglePromptPicker);
    const onSlashQueryActiveRef = useRef(onSlashQueryActive);
    onSendRef.current = onSend;
    onStopRef.current = onStop;
    onDraftChangeRef.current = onDraftChange;
    onPasteRef.current = onPaste;
    onAttachRef.current = onAttach;
    onTogglePromptPickerRef.current = onTogglePromptPicker;
    onSlashQueryActiveRef.current = onSlashQueryActive;
    const [text, setTextState] = useState(initialText);
    const [slashMenuHidden, setSlashMenuHidden] = useState(false);
    const [slashIndex, setSlashIndex] = useState(0);
    const [mentionMenuHidden, setMentionMenuHidden] = useState(false);
    const [mentionFiles, setMentionFiles] = useState<string[]>([]);
    const [mentionIndex, setMentionIndex] = useState(0);

    const applyText = (value: string) => {
      textRef.current = value;
      setTextState(value);
      onDraftChangeRef.current(sessionId, value);
    };

    useEffect(() => {
      if (initialText === textRef.current) return;
      textRef.current = initialText;
      setTextState(initialText);
    }, [initialText]);

    useEffect(() => {
      if (promptPickerOpen) setSlashMenuHidden(true);
    }, [promptPickerOpen]);

    const focusEnd = () => {
      requestAnimationFrame(() => {
        const input = textareaRef.current;
        if (!input) return;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      });
    };

    useImperativeHandle(
      ref,
      () => ({
        setText: (value: string) => applyText(value),
        insertBlock: (value: string) => {
          const current = textRef.current;
          applyText(current.trim() ? `${current.trimEnd()}\n${value}` : value);
          focusEnd();
        },
        insertMention: (path: string) => {
          const current = textRef.current;
          applyText(
            current.trim()
              ? `${current.trimEnd()} @${path} `
              : `@${path} `,
          );
          focusEnd();
        },
        getText: () => textRef.current,
        focus: () => textareaRef.current?.focus(),
      }),
      [sessionId],
    );

    const slashMatches = useMemo(() => {
      if (!sessionId || slashMenuHidden) return [];
      const match = text.match(/^\/([^\s]*)$/);
      if (!match) return [];
      const query = match[1].toLowerCase();
      return slashCommands
        .filter(
          (command) =>
            command.name.toLowerCase().startsWith(query) ||
            (command.aliases || []).some((alias) =>
              alias.toLowerCase().startsWith(query),
            ),
        )
        .slice(0, 8);
    }, [sessionId, slashCommands, slashMenuHidden, text]);
    const selectedSlashIndex = slashMatches.length
      ? Math.min(slashIndex, slashMatches.length - 1)
      : 0;
    const slashQueryActive =
      !slashMenuHidden && /^\/([^\s]*)$/.test(text);
    useEffect(() => {
      onSlashQueryActiveRef.current?.(slashQueryActive);
    }, [slashQueryActive]);

    const mentionQuery = useMemo(() => {
      if (!cwd || mentionMenuHidden) return null;
      const match = text.match(/(?:^|\s)@([^\s]*)$/);
      return match ? match[1] : null;
    }, [cwd, mentionMenuHidden, text]);

    useEffect(() => {
      if (mentionQuery === null || !cwd) {
        setMentionFiles([]);
        return;
      }
      let cancelled = false;
      const timer = window.setTimeout(() => {
        void invoke<string[]>("search_mention_files", {
          cwd,
          query: mentionQuery,
          limit: 12,
        })
          .then((files) => {
            if (cancelled) return;
            setMentionFiles(Array.isArray(files) ? files : []);
            setMentionIndex(0);
          })
          .catch(() => {
            if (!cancelled) setMentionFiles([]);
          });
      }, 160);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }, [cwd, mentionQuery]);

    const selectedMentionIndex = mentionFiles.length
      ? Math.min(mentionIndex, mentionFiles.length - 1)
      : 0;

    const chooseSlashCommand = (command: SlashCommandInfo) => {
      applyText(`/${command.name} `);
      setSlashMenuHidden(true);
      focusEnd();
    };

    const chooseMentionFile = (file: string) => {
      const match = textRef.current.match(/(^|\s)@([^\s]*)$/);
      if (!match || match.index === undefined) return;
      const prefix = textRef.current.slice(0, match.index) + match[1];
      applyText(`${prefix}@${file} `);
      setMentionMenuHidden(true);
      setMentionFiles([]);
      focusEnd();
    };

    const pulseSend = () => {
      if (reduceMotion) return;
      const button = sendButtonRef.current;
      if (!button || typeof button.animate !== "function") return;
      button.getAnimations().forEach((animation) => animation.cancel());
      button.animate(
        [
          { transform: "scale(1)" },
          { transform: "scale(.9)", offset: 0.35 },
          { transform: "scale(1)" },
        ],
        { duration: 240, easing: "cubic-bezier(.22, 1, .36, 1)" },
      );
    };

    const submit = (steer = false) => {
      const value = textRef.current;
      if (!value.trim()) return;
      if (!onSendRef.current(value, steer)) return;
      applyText("");
      setSlashMenuHidden(true);
      setMentionMenuHidden(true);
      setMentionFiles([]);
      pulseSend();
    };

    const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing) return;
      if (slashMatches.length) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setSlashIndex((selectedSlashIndex + 1) % slashMatches.length);
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setSlashIndex(
            (selectedSlashIndex - 1 + slashMatches.length) %
              slashMatches.length,
          );
          return;
        }
        if (
          event.key === "Tab" ||
          (event.key === "Enter" &&
            !event.shiftKey &&
            !event.metaKey &&
            !event.ctrlKey)
        ) {
          event.preventDefault();
          chooseSlashCommand(slashMatches[selectedSlashIndex]);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          setSlashMenuHidden(true);
          return;
        }
      }
      if (mentionQuery !== null && mentionFiles.length) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setMentionIndex(
            (selectedMentionIndex + 1) % mentionFiles.length,
          );
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setMentionIndex(
            (selectedMentionIndex - 1 + mentionFiles.length) %
              mentionFiles.length,
          );
          return;
        }
        if (
          event.key === "Tab" ||
          (event.key === "Enter" &&
            !event.shiftKey &&
            !event.metaKey &&
            !event.ctrlKey)
        ) {
          event.preventDefault();
          chooseMentionFile(mentionFiles[selectedMentionIndex]);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          setMentionMenuHidden(true);
          return;
        }
      }
      if (
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey
      ) {
        event.preventDefault();
        submit(false);
      }
    };

    const hasText = Boolean(text.trim());
    return (
      <>
        {slashMatches.length ? (
          <div
            className="slash-menu"
            role="listbox"
            aria-label={tr("ui.slash_commands")}
          >
            {slashMatches.map((command, index) => (
              <button
                key={`${command.name}-${index}`}
                type="button"
                role="option"
                aria-selected={index === selectedSlashIndex}
                className={`slash-item${index === selectedSlashIndex ? " active" : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  chooseSlashCommand(command);
                }}
                onMouseEnter={() => setSlashIndex(index)}
              >
                <span className="slash-command-name">/{command.name}</span>
                {command.argumentHint ? (
                  <span className="slash-command-arg">
                    {command.argumentHint}
                  </span>
                ) : null}
                <span className="slash-command-desc">
                  {command.description}
                </span>
              </button>
            ))}
          </div>
        ) : null}
        {mentionQuery !== null && mentionFiles.length ? (
          <div
            className="slash-menu mention-menu"
            role="listbox"
            aria-label={tr("ui.file_suggestions")}
          >
            {mentionFiles.map((file, index) => (
              <button
                key={file}
                type="button"
                role="option"
                aria-selected={index === selectedMentionIndex}
                className={`slash-item mention-item${
                  index === selectedMentionIndex ? " active" : ""
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  chooseMentionFile(file);
                }}
                onMouseEnter={() => setMentionIndex(index)}
              >
                <span className="slash-command-name">@{file}</span>
              </button>
            ))}
          </div>
        ) : null}
        <textarea
          id="composerInput"
          ref={textareaRef}
          rows={1}
          value={text}
          placeholder={tr("ui.message_placeholder")}
          spellCheck={false}
          onPaste={onPasteRef.current}
          onChange={(event) => {
            applyText(event.target.value);
            setSlashMenuHidden(false);
            setSlashIndex(0);
            setMentionMenuHidden(false);
            setMentionIndex(0);
          }}
          onKeyDown={onKeyDown}
        />
        <div className="composer-bar">
          {left}
          <div className="composer-right">
            {!running && retryText ? (
              <button
                className="btn ghost small"
                title={tr("ui.retry_last_message")}
                onClick={() => applyText(retryText)}
              >
                <Icon name="restore" />
              </button>
            ) : null}
            <button
              className={`btn ghost small${promptPickerOpen ? " active" : ""}`}
              title={tr("ui.use_prompt_template")}
              aria-label={tr("ui.use_prompt_template")}
              onClick={() => {
                setSlashMenuHidden(true);
                onTogglePromptPickerRef.current();
              }}
            >
              <Icon name="note" />
            </button>
            <button
              className="btn ghost small"
              title={tr("ui.attach_file")}
              onClick={() => onAttachRef.current()}
            >
              <Icon name="paperclip" />
            </button>
            {running ? (
              <>
                {hasText ? (
                  <button
                    ref={sendButtonRef}
                    className="btn ghost small"
                    title={tr("ui.steer_and_send")}
                    onClick={() => submit(true)}
                  >
                    <Icon name="send" />
                  </button>
                ) : null}
                <button
                  className="send-btn stop"
                  title={tr("ui.stop")}
                  disabled={stopping}
                  onClick={() => onStopRef.current()}
                >
                  <Icon name="stop" />
                </button>
              </>
            ) : (
              <button
                ref={sendButtonRef}
                className="send-btn"
                title={tr("ui.send")}
                disabled={!hasText}
                onClick={() => submit(false)}
              >
                <Icon name="send" />
              </button>
            )}
          </div>
        </div>
      </>
    );
  },
);
