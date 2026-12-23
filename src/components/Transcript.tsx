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

import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { MessageDto, SessionView, ToolCall } from "../types";
import { fmtNum, minuteOf, toolIcon } from "../lib";
import { Icon } from "./Icon";
import { Markdown, StreamingMarkdown } from "./Markdown";
import { tr } from "../i18n";
import { useLiveText } from "../liveText";

type TodoItem = { content?: string; status?: string; activeForm?: string };
type DiffLine = { kind: "add" | "del"; text: string };

// Tool results can be hundreds of KB. Rendering them all (even inside a
// collapsed card) makes large transcripts slow, so cap the preview and let
// the user opt into the full text.
const TOOL_OUTPUT_PREVIEW = 24_000;

function isFreshMessage(timestamp?: string | null) {
  if (!timestamp) return false;
  const time = Date.parse(timestamp);
  return Number.isFinite(time) && Date.now() - time < 2500;
}

function toolInput(tool: ToolCall): Record<string, unknown> | null {
  return tool.input && typeof tool.input === "object"
    ? (tool.input as Record<string, unknown>)
    : null;
}

function todoItems(tool: ToolCall): TodoItem[] | null {
  if (tool.name !== "TodoWrite") return null;
  const todos = toolInput(tool)?.todos;
  return Array.isArray(todos) ? (todos as TodoItem[]) : null;
}

function diffLines(tool: ToolCall): DiffLine[] | null {
  const input = toolInput(tool);
  if (!input) return null;
  if (
    tool.name === "Edit" &&
    typeof input.old_string === "string" &&
    typeof input.new_string === "string"
  ) {
    const oldLines = input.old_string.split("\n").slice(0, 120);
    const newLines = input.new_string.split("\n").slice(0, 120);
    return [
      ...oldLines.map((text) => ({ kind: "del" as const, text })),
      ...newLines.map((text) => ({ kind: "add" as const, text })),
    ];
  }
  if (tool.name === "Write" && typeof input.content === "string") {
    return input.content
      .split("\n")
      .slice(0, 120)
      .map((text) => ({ kind: "add" as const, text }));
  }
  return null;
}

function TodoCard({ tool }: { tool: ToolCall }) {
  const items = todoItems(tool) || [];
  const done = items.filter((item) => item.status === "completed").length;
  return (
    <div className="todo-card">
      <div className="todo-head">
        <Icon name="check" />
        <b>{tr("ui.task_list")}</b>
        <span className="muted">
          {done}/{items.length}
        </span>
      </div>
      {items.map((item, index) => {
        const status =
          item.status === "completed" ? "done" : item.status === "in_progress" ? "active" : "";
        return (
          <div className={`todo-item ${status}`} key={`${item.content || "todo"}-${index}`}>
            <span className="todo-box">
              {item.status === "completed" ? <Icon name="check" /> : null}
            </span>
            <span>{item.content || item.activeForm || tr("ui.untitled_task")}</span>
          </div>
        );
      })}
    </div>
  );
}

function DiffView({ tool }: { tool: ToolCall }) {
  const lines = diffLines(tool);
  if (!lines) return null;
  return (
    <div className="diff">
      {lines.map((line, index) => (
        <div className={`diff-line ${line.kind}`} key={`${line.kind}-${index}`}>
          <span className="ln">{index + 1}</span>
          <span>
            {line.kind === "add" ? "+" : "-"}
            {line.text || " "}
          </span>
        </div>
      ))}
    </div>
  );
}

function ToolCard({
  tool,
  defaultOpen,
  onOpenSubagent,
}: {
  tool: ToolCall;
  defaultOpen: boolean;
  onOpenSubagent?: (toolUseId: string) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [animateBody, setAnimateBody] = useState(false);
  const [showFullOutput, setShowFullOutput] = useState(false);
  const output =
    typeof tool.output === "string" ? tool.output : tool.output ?? "";
  const outputTruncated =
    open && !showFullOutput && output.length > TOOL_OUTPUT_PREVIEW;
  const shownOutput = outputTruncated
    ? output.slice(0, TOOL_OUTPUT_PREVIEW)
    : output;
  const status = tool.isError
    ? "error"
    : tool.running
      ? "running"
      : tool.output != null
        ? "ok"
        : "";
  return (
    <div className={`tool${open ? " open" : ""}`}>
      <div
        className="tool-head"
        onClick={() => {
          setAnimateBody(true);
          setOpen((value) => !value);
        }}
      >
        <span className="tool-icon">
          <Icon name={toolIcon(tool.name)} />
        </span>
        <span className="tool-name">{tool.name}</span>
        <span className="tool-summary" title={tool.summary}>
          {tool.summary || "—"}
        </span>
        {status === "error" ? (
          <span className="tool-status error">
            <Icon name="alert" />
            {tr("ui.tool_error")}
          </span>
        ) : status === "running" ? (
          <span className="tool-status running">
            <span className="spinner" aria-hidden="true" />
            {tr("ui.tool_running_status")}
          </span>
        ) : status === "ok" ? (
          <span className="tool-status ok">
            <Icon name="check" />
            {tr("ui.tool_done")}
          </span>
        ) : (
          <span className="tool-status">{tr("ui.tool_no_result")}</span>
        )}
        {tool.id &&
        (tool.name === "Task" || tool.name === "Agent") &&
        onOpenSubagent ? (
          <button
            className="tool-subagent"
            title={tr("ui.open_subagent_transcript")}
            onClick={(event) => {
              event.stopPropagation();
              onOpenSubagent(tool.id);
            }}
          >
            <Icon name="fork" />
          </button>
        ) : null}
        <span className="tool-caret">
          <Icon name="chevron" />
        </span>
      </div>
      {open ? (
        <div className={`tool-body${animateBody ? " enter" : ""}`}>
          <span className="out-label">{tr("ui.tool_call")}</span>
          {tool.summary || tr("ui.tool_no_summary")}
          {diffLines(tool) ? <DiffView tool={tool} /> : null}
          <span className="out-label" style={{ marginTop: 10 }}>
            {tr("ui.tool_result")}
          </span>
          {tool.output != null
            ? shownOutput || tr("ui.tool_no_output")
            : tr("ui.no_captured_output_possibly_outside_the_current_preview_window")}
          {outputTruncated ? (
            <button
              className="tool-more"
              onClick={() => setShowFullOutput(true)}
            >
              {tr("ui.show_full_output", { count: fmtNum(output.length) })}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const MemoToolCard = memo(
  ToolCard,
  (previous, next) =>
    previous.tool === next.tool &&
    previous.defaultOpen === next.defaultOpen,
);

function Thinking({ text, defaultOpen }: { text: string; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`thinking${open ? " open" : ""}`}>
      <button className="thinking-toggle" onClick={() => setOpen((value) => !value)}>
        <Icon name="chevron" />
        {tr("ui.thinking")}
      </button>
      {open ? (
        <div className="thinking-body" style={{ whiteSpace: "pre-wrap" }}>
          {text}
        </div>
      ) : null}
    </div>
  );
}

function LiveAssistantBody({
  runId,
  expandThinking,
}: {
  runId: string;
  expandThinking: boolean;
}) {
  const live = useLiveText(runId);
  return (
    <>
      {live.text ? (
        <StreamingMarkdown text={live.text} />
      ) : (
        <div className="msg-placeholder">
          <span>{tr("ui.responding_placeholder")}</span>
          <span className="typing" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        </div>
      )}
      {live.thinking ? (
        <Thinking text={live.thinking} defaultOpen={expandThinking} />
      ) : null}
    </>
  );
}

function MessageBlock({
  message,
  showTools,
  expandClaude,
  expandThinking,
  language,
  onForkFromMessage,
  onCopyMessage,
  onRetryMessage,
  onEditMessage,
  onRewindMessage,
  onOpenSubagent,
}: {
  message: MessageDto;
  showTools: boolean;
  expandClaude: boolean;
  expandThinking: boolean;
  language: string;
  onForkFromMessage: (messageId: string) => void;
  onCopyMessage: (text: string) => void;
  onRetryMessage: (message: MessageDto) => void;
  onEditMessage: (message: MessageDto) => void;
  onRewindMessage: (messageId: string) => void;
  onOpenSubagent?: (toolUseId: string) => void;
}) {
  const isUser = message.role === "user";
  const justSent =
    isUser &&
    !message.liveRunId &&
    (message.id.startsWith("live-user-") || isFreshMessage(message.timestamp));
  return (
    <div>
      <div
        className={`msg ${isUser ? "user" : "assistant"}${
          justSent ? " msg-enter" : ""
        }`}
        lang={language}
      >
        <div className={`msg-avatar${isUser ? "" : " ai"}`}>
          {isUser ? tr("ui.me") : "C"}
        </div>
        <div className="msg-body">
          <div className="msg-role">
            <b>{isUser ? tr("ui.you") : "Claude"}</b>
            <span className="time">{minuteOf(message.timestamp)}</span>
            <span className="msg-actions">
              {isUser &&
              message.text.trim() &&
              !message.liveRunId &&
              !message.id.startsWith("live-") ? (
                <button
                  className="msg-rewind"
                  title={tr("ui.rewind_files")}
                  onClick={() => onRewindMessage(message.id)}
                >
                  <Icon name="clock" />
                </button>
              ) : null}
              {isUser &&
              message.text.trim() &&
              !message.liveRunId &&
              !message.id.startsWith("live-") ? (
                <button
                  className="msg-edit"
                  title={tr("ui.edit_and_resend")}
                  aria-label={tr("ui.edit_and_resend")}
                  onClick={() => onEditMessage(message)}
                >
                  <Icon name="edit" />
                </button>
              ) : null}
              {isUser &&
              message.text.trim() &&
              !message.liveRunId &&
              !message.id.startsWith("live-") ? (
                <button
                  className="msg-retry"
                  title={tr("ui.resend_message")}
                  aria-label={tr("ui.resend_message")}
                  onClick={() => onRetryMessage(message)}
                >
                  <Icon name="restore" />
                </button>
              ) : null}
              {!isUser &&
              message.text.trim() &&
              !message.liveRunId &&
              !message.id.startsWith("live-") ? (
                <button
                  className="msg-retry"
                  title={tr("ui.regenerate_response")}
                  aria-label={tr("ui.regenerate_response")}
                  onClick={() => onRetryMessage(message)}
                >
                  <Icon name="restore" />
                </button>
              ) : null}
              {message.text.trim() && !message.liveRunId ? (
                <button
                  className="msg-copy"
                  title={tr("ui.copy_message")}
                  onClick={() => onCopyMessage(message.text)}
                >
                  <Icon name="copy" />
                </button>
              ) : null}
              {!message.id.startsWith("live-") ? (
                <button
                  className="msg-fork"
                  title={tr("ui.fork_from_here")}
                  onClick={() => onForkFromMessage(message.id)}
                >
                  <Icon name="fork" />
                </button>
              ) : null}
            </span>
          </div>
          {isUser && message.attachments?.length ? (
            <div className="msg-attachments">
              {message.attachments.map((name, index) => (
                <span key={`${name}-${index}`}>
                  <Icon name="paperclip" />
                  {name}
                </span>
              ))}
            </div>
          ) : null}
          {message.liveRunId ? (
            <LiveAssistantBody
              runId={message.liveRunId}
              expandThinking={expandThinking}
            />
          ) : (
            <>
              {message.text ? <Markdown text={message.text} /> : null}
              {!isUser && message.thinking ? (
                <Thinking text={message.thinking} defaultOpen={expandThinking} />
              ) : null}
            </>
          )}
        </div>
      </div>
      {showTools
        ? message.tools.map((tool, index) => {
            const key = tool.id || `${message.id}-${tool.name}-${index}`;
            return todoItems(tool) ? (
              <TodoCard key={key} tool={tool} />
            ) : (
              <MemoToolCard
                key={key}
                tool={tool}
                defaultOpen={expandClaude}
                onOpenSubagent={onOpenSubagent}
              />
            );
          })
        : null}
    </div>
  );
}

const MemoMessageBlock = memo(
  MessageBlock,
  (previous, next) =>
    previous.message === next.message &&
    previous.showTools === next.showTools &&
    previous.expandClaude === next.expandClaude &&
    previous.expandThinking === next.expandThinking &&
    previous.language === next.language,
);

export const Transcript = memo(function Transcript({
  session,
  messages,
  loading,
  error,
  showTools,
  expandClaude,
  expandThinking,
  language,
  scrollRef,
  recentMode,
  bottomSignal,
  targetMessageId,
  focusTarget,
  searchMatchIds,
  followLatest,
  onForkFromMessage,
  onCopyMessage,
  onRetryMessage,
  onEditMessage,
  onRewindMessage,
  onOpenSubagent,
}: {
  session: SessionView | null;
  messages: MessageDto[];
  loading: boolean;
  error: string | null;
  showTools: boolean;
  expandClaude: boolean;
  expandThinking: boolean;
  language: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  recentMode: boolean;
  bottomSignal: number;
  targetMessageId: string | null;
  focusTarget?: { messageId: string; nonce: number } | null;
  searchMatchIds?: Set<string>;
  followLatest: boolean;
  onForkFromMessage: (messageId: string) => void;
  onCopyMessage: (text: string) => void;
  onRetryMessage: (message: MessageDto) => void;
  onEditMessage: (message: MessageDto) => void;
  onRewindMessage: (messageId: string) => void;
  onOpenSubagent?: (toolUseId: string) => void;
}) {
  const handledBottomSignal = useRef({ signal: 0, length: 0 });
  const tailMessageIdRef = useRef<string | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const [highlightTarget, setHighlightTarget] = useState<string | null>(null);
  // The live assistant row grows every frame. Keeping it inside the
  // virtualizer makes measureElement -> total-size -> re-render churn on every
  // delta and causes visible jitter in WebKit. Render it as a normal flow row
  // after the virtualized history instead.
  const liveMessage =
    messages.length && messages[messages.length - 1]?.liveRunId
      ? messages[messages.length - 1]
      : null;
  const virtualMessages = useMemo(
    () => (liveMessage ? messages.slice(0, -1) : messages),
    [liveMessage, messages],
  );
  const rowVirtualizer = useVirtualizer({
    count: virtualMessages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 180,
    overscan: 6,
    paddingStart: 12,
  });

  useEffect(() => {
    if (!recentMode || !messages.length) return;
    // Only pin when the tail itself changed (new/latest message). Prepending
    // older pages keeps the same tail and must preserve the reading position.
    const tailId = messages[messages.length - 1]?.id ?? null;
    if (tailMessageIdRef.current === tailId) return;
    tailMessageIdRef.current = tailId;
    const container = scrollRef.current;
    if (!container) return;
    let frame = 0;
    let remaining = 6;
    let stopped = false;
    let expectedTop = container.scrollTop;
    const pin = () => {
      if (stopped) return;
      // A user (or a test) may scroll away while the post-load pin burst is
      // still running. Never drag the viewport back down in that case.
      if (container.scrollTop < expectedTop - 4) {
        stopped = true;
        cancelAnimationFrame(frame);
        return;
      }
      expectedTop = container.scrollHeight - container.clientHeight;
      container.scrollTop = expectedTop;
      remaining -= 1;
      if (remaining > 0) frame = requestAnimationFrame(pin);
    };
    pin();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
    };
  }, [messages, recentMode, scrollRef]);

  useEffect(() => {
    if (!bottomSignal || !messages.length) return;
    const handled = handledBottomSignal.current;
    if (handled.signal === bottomSignal && handled.length === messages.length) {
      return;
    }
    handledBottomSignal.current = {
      signal: bottomSignal,
      length: messages.length,
    };
    const container = scrollRef.current;
    if (!container) return;
    // Smoothly approach the real scroll bottom. Avoid scrollToIndex here:
    // it re-estimates unmeasured rows and visibly bounces while they settle.
    let frame = 0;
    let remaining = 16;
    const step = () => {
      const target = container.scrollHeight - container.clientHeight;
      const distance = target - container.scrollTop;
      if (distance <= 0.5 || remaining <= 0) return;
      container.scrollTop = Math.min(
        target,
        container.scrollTop + Math.max(2, distance * 0.5),
      );
      remaining -= 1;
      frame = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(frame);
  }, [bottomSignal, messages.length, scrollRef]);

  useEffect(() => {
    if (!targetMessageId || !messages.length) return;
    const index = virtualMessages.findIndex(
      (message) => message.id === targetMessageId,
    );
    if (index < 0) return;
    setHighlightTarget(targetMessageId);
    let frame = 0;
    let remaining = 6;
    const settle = () => {
      rowVirtualizer.scrollToIndex(index, { align: "center" });
      remaining -= 1;
      if (remaining > 0) frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    const timer = window.setTimeout(() => setHighlightTarget(null), 2400);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [rowVirtualizer, targetMessageId, virtualMessages]);

  useEffect(() => {
    if (!focusTarget?.messageId || !messages.length) return;
    const index = virtualMessages.findIndex(
      (message) => message.id === focusTarget.messageId,
    );
    if (index < 0) return;
    setHighlightTarget(focusTarget.messageId);
    let frame = 0;
    let remaining = 8;
    const settle = () => {
      rowVirtualizer.scrollToIndex(index, { align: "center" });
      remaining -= 1;
      if (remaining > 0) frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    const timer = window.setTimeout(() => setHighlightTarget(null), 2400);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [
    focusTarget?.messageId,
    focusTarget?.nonce,
    rowVirtualizer,
    virtualMessages,
  ]);

  // Follow the real rendered bottom instead of scrollToIndex, which
  // re-estimates the live row and visibly bounces. While a run is active,
  // pin to the true bottom every frame: streaming grows the live row in
  // bursts, and a resize/easing-based catch-up produces a visible sawtooth.
  // The loop only exists for the lifetime of a live run.
  useEffect(() => {
    if (!followLatest) return;
    const container = scrollRef.current;
    const content = transcriptRef.current;
    if (!container) return;
    let detached = false;
    let stopped = false;
    let lastProgrammaticAt = 0;
    let frame = 0;

    const pin = () => {
      if (stopped || detached || document.hidden) return;
      const target = container.scrollHeight - container.clientHeight;
      if (target <= 0) return;
      if (Math.abs(target - container.scrollTop) > 0.5) {
        lastProgrammaticAt = performance.now();
        container.scrollTop = target;
      }
    };

    const loop = () => {
      pin();
      frame = requestAnimationFrame(loop);
    };

    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) {
        detached = true;
        return;
      }
      const target = container.scrollHeight - container.clientHeight;
      if (target - container.scrollTop < 40) detached = false;
    };
    const onVisibility = () => {
      if (!document.hidden) pin();
    };
    const onScroll = () => {
      if (stopped || performance.now() - lastProgrammaticAt < 150) return;
      const target = container.scrollHeight - container.clientHeight;
      const distance = target - container.scrollTop;
      if (distance > 40) detached = true;
      else if (distance < 4) detached = false;
    };

    // The rAF loop covers plain streaming; the observer additionally pins in
    // the same frame as a post-commit height change (after layout, before
    // paint), which removes the one-frame gap the loop alone can leave.
    const observer = content ? new ResizeObserver(pin) : null;
    if (content) observer?.observe(content);

    container.addEventListener("wheel", onWheel, { passive: true });
    container.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    frame = requestAnimationFrame(loop);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [followLatest, scrollRef]);

  if (!session) {
    return (
      <div className="transcript">
        <div className="empty-list">
          {tr("ui.select_a_session_to_view_the_full_transcript")}
        </div>
      </div>
    );
  }

  if (!messages.length) {
    return (
      <div className="transcript" id="transcript">
        <div className="system-divider">
          {loading
            ? tr("ui.loading_transcript")
            : error || tr("ui.no_previewable_text_messages_in_this_session")}
        </div>
      </div>
    );
  }

  return (
    <div
      className="transcript virtual-transcript"
      id="transcript"
      ref={transcriptRef}
    >
      <div
        style={{
          height: `${rowVirtualizer.getTotalSize()}px`,
          width: "100%",
          position: "relative",
        }}
      >
        {rowVirtualizer.getVirtualItems().map((virtualRow) => {
          const message = virtualMessages[virtualRow.index];
          if (!message) return null;
          return (
            <div
              key={`${message.id}-${virtualRow.index}`}
              data-index={virtualRow.index}
              ref={rowVirtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${virtualRow.start}px)`,
              }}
            >
              <div
                className={`virtual-message${
                  highlightTarget === message.id ? " target" : ""
                }${searchMatchIds?.has(message.id) ? " match" : ""}`}
              >
                <MemoMessageBlock
                  message={message}
                  showTools={showTools}
                  expandClaude={expandClaude}
                  expandThinking={expandThinking}
                  language={language}
                  onForkFromMessage={onForkFromMessage}
                  onCopyMessage={onCopyMessage}
                  onRetryMessage={onRetryMessage}
                  onEditMessage={onEditMessage}
                  onRewindMessage={onRewindMessage}
                  onOpenSubagent={onOpenSubagent}
                />
              </div>
            </div>
          );
        })}
      </div>
      {liveMessage ? (
        <div className="virtual-message live-virtual-message">
          <MemoMessageBlock
            message={liveMessage}
            showTools={showTools}
            expandClaude={expandClaude}
            expandThinking={expandThinking}
            language={language}
            onForkFromMessage={onForkFromMessage}
            onCopyMessage={onCopyMessage}
            onRetryMessage={onRetryMessage}
            onEditMessage={onEditMessage}
            onRewindMessage={onRewindMessage}
            onOpenSubagent={onOpenSubagent}
          />
        </div>
      ) : null}
      <div className="transcript-end-spacer" aria-hidden="true" />
    </div>
  );
});
