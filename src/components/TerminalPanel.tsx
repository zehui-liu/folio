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

import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import { ClipboardAddon } from "@xterm/addon-clipboard";
import "@xterm/xterm/css/xterm.css";
import { Icon } from "./Icon";
import { tr } from "../i18n";
import { THEMES } from "../lib";
import type { TerminalProcessStatus } from "./SessionStatus";

function decodeBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

type TerminalThemeMode = "auto" | "dark" | "light";
type TerminalCursorStyle = "bar" | "block" | "underline";

// Claude Code's TUI uses ANSI background colors for banners, input mode and
// inline code. xterm's stock bright palette is extremely saturated, which
// looks noisy on the warm paper/graphite themes. Keep the same semantic
// colors but use the app's muted palette and let xterm adjust foreground
// contrast for colored cells.
const ANSI_LIGHT: Partial<ITheme> = {
  black: "#2c2620",
  red: "#a34c2e",
  green: "#4b7445",
  yellow: "#8a5f1c",
  blue: "#456a96",
  magenta: "#7b4f79",
  cyan: "#3d746d",
  white: "#6e6659",
  brightBlack: "#776f61",
  brightRed: "#b45f5f",
  brightGreen: "#6f8f63",
  brightYellow: "#a98545",
  brightBlue: "#5f7fa3",
  brightMagenta: "#9a6b96",
  brightCyan: "#5f9c93",
  brightWhite: "#2c2620",
};

const ANSI_DARK: Partial<ITheme> = {
  black: "#151513",
  red: "#d97b7b",
  green: "#82b07a",
  yellow: "#e2a75a",
  blue: "#8aa9cc",
  magenta: "#b99ac8",
  cyan: "#8fc0b8",
  white: "#d8d0c4",
  brightBlack: "#6e6659",
  brightRed: "#e58f8f",
  brightGreen: "#9ec596",
  brightYellow: "#edc17d",
  brightBlue: "#a6c1df",
  brightMagenta: "#d0a8cf",
  brightCyan: "#a6d6cd",
  brightWhite: "#f3f0e9",
};

const TERMINAL_THEMES: Record<"dark" | "light", ITheme> = {
  dark: {
    ...ANSI_DARK,
    background: "#151513",
    foreground: "#f3f0e9",
    cursor: "#d97757",
    cursorAccent: "#151513",
    selectionBackground: "#3a3630",
  },
  light: {
    ...ANSI_LIGHT,
    background: "#fefcf9",
    foreground: "#2c2620",
    cursor: "#c2623f",
    cursorAccent: "#fefcf9",
    selectionBackground: "#e8ddce",
  },
};

function initialTerminalTheme(
  mode: TerminalThemeMode,
  appThemeId: string,
): ITheme {
  if (mode !== "auto") return TERMINAL_THEMES[mode];
  const theme = THEMES[appThemeId];
  if (!theme) return TERMINAL_THEMES.dark;
  return {
    ...(theme.kind === "dark" ? ANSI_DARK : ANSI_LIGHT),
    background: theme.sw[0],
    foreground: theme.kind === "dark" ? "#f3f0e9" : "#2c2620",
    cursor: theme.sw[3],
    cursorAccent: theme.sw[0],
    selectionBackground: theme.kind === "dark" ? "#3a3630" : "#e8ddce",
  };
}

function resolveTerminalTheme(
  mode: TerminalThemeMode,
  appThemeId: string,
): ITheme {
  // Resolve from the app theme id rather than getComputedStyle: App applies
  // data-theme in a layout effect, and child render effects can otherwise read
  // the previous theme and leave the terminal one theme behind.
  return initialTerminalTheme(mode, appThemeId);
}

type PtyAttach = {
  reused: boolean;
  instance?: number;
  data: string;
  seq: number;
  cols: number;
  rows: number;
  running: boolean;
};

export const TerminalPanel = memo(
  function TerminalPanel({
  ptyId,
  cwd,
  sessionId,
  newSessionId,
  active,
  fontSize,
  scrollback,
  theme,
  cursorStyle,
  cursorBlink,
  appThemeId,
  onActivity,
  onInput,
  onStatusChange,
  onExit,
}: {
  ptyId: string;
  cwd: string;
  sessionId?: string | null;
  newSessionId?: string | null;
  active: boolean;
  fontSize: number;
  scrollback: number;
  theme: TerminalThemeMode;
  cursorStyle: TerminalCursorStyle;
  cursorBlink: boolean;
  appThemeId: string;
  onActivity?: () => void;
  onInput?: (data: string) => void;
  onStatusChange?: (status: TerminalProcessStatus) => void;
  onExit?: () => void;
}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const ptyIdRef = useRef(ptyId);
  const fontSizeRef = useRef(fontSize);
  const activeRef = useRef(active);
  const onExitRef = useRef(onExit);
  const onActivityRef = useRef(onActivity);
  const onInputRef = useRef(onInput);
  const onStatusChangeRef = useRef(onStatusChange);
  const [status, setStatus] = useState<TerminalProcessStatus>("running");
  const [booting, setBooting] = useState(true);
  const [generation, setGeneration] = useState(0);
  const [oscTitle, setOscTitle] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchCount, setSearchCount] = useState(0);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const searchOpenRef = useRef(searchOpen);
  const searchTermRef = useRef(searchTerm);
  const searchInputRef = useRef<HTMLInputElement>(null);

  activeRef.current = active;
  onExitRef.current = onExit;
  onActivityRef.current = onActivity;
  onInputRef.current = onInput;
  onStatusChangeRef.current = onStatusChange;
  ptyIdRef.current = ptyId;
  fontSizeRef.current = fontSize;
  searchOpenRef.current = searchOpen;
  searchTermRef.current = searchTerm;

  const copyTerminalSelection = () => {
    const terminal = terminalRef.current;
    if (!terminal) return false;
    const selection = terminal.getSelection();
    if (!selection) return false;
    const fallback = () => {
      const area = document.createElement("textarea");
      area.value = selection;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
      } finally {
        area.remove();
      }
    };
    const clipboard = navigator.clipboard;
    if (clipboard?.writeText) {
      void clipboard.writeText(selection).catch(fallback);
    } else {
      fallback();
    }
    return true;
  };

  const pasteIntoTerminal = async () => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.focus();
    let text = "";
    const clipboard = navigator.clipboard;
    if (clipboard?.readText) {
      try {
        text = await clipboard.readText();
      } catch {
        // Fall through to the native clipboard command.
      }
    }
    if (!text) {
      try {
        text = await invoke<string>("read_clipboard_text");
      } catch {
        // The native Edit menu remains available as a final fallback.
      }
    }
    if (text) terminal.paste(text);
  };

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [contextMenu]);

  useEffect(() => {
    setContextMenu(null);
  }, [generation, ptyId, sessionId]);

  useEffect(() => {
    onStatusChangeRef.current?.(status);
  }, [status]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const id = ptyId;
    setStatus("running");
    setBooting(true);

    const terminal = new Terminal({
      allowProposedApi: true,
      cursorStyle,
      cursorWidth: cursorStyle === "bar" ? 2 : 1,
      cursorBlink,
      cursorInactiveStyle: cursorStyle,
      fontFamily:
        'SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace',
      fontSize,
      lineHeight: 1.35,
      scrollback,
      minimumContrastRatio: 4.5,
      theme: initialTerminalTheme(theme, appThemeId),
    });
    terminalRef.current = terminal;
    mount.dataset.cursorStyle = cursorStyle;
    mount.dataset.cursorBlink = String(cursorBlink);
    const fit = new FitAddon();
    fitRef.current = fit;
    terminal.loadAddon(fit);
    terminal.open(mount);

    try {
      terminal.loadAddon(new Unicode11Addon());
      terminal.unicode.activeVersion = "11";
    } catch {
      // Unicode 11 is an enhancement; the default width table still works.
    }
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      terminal.loadAddon(webgl);
    } catch {
      // Fall back to xterm's default renderer when WebGL is unavailable.
    }
    const search = new SearchAddon();
    terminal.loadAddon(search);
    searchAddonRef.current = search;
    const searchResults = search.onDidChangeResults((result) => {
      setSearchIndex(result.resultIndex);
      setSearchCount(result.resultCount);
    });
    try {
      terminal.loadAddon(new ClipboardAddon());
    } catch {
      // OSC 52 clipboard support is optional.
    }
    const titleListener = terminal.onTitleChange((value) => {
      setOscTitle(value.trim());
    });
    // Cmd+C through the native Edit menu arrives as a DOM copy command, not
    // as a keydown. xterm's visual selection lives on its canvas, so put that
    // text on the clipboard event explicitly.
    const handleCopy = (event: ClipboardEvent) => {
      if (!terminal.hasSelection()) return;
      const selection = terminal.getSelection();
      if (!selection) return;
      event.clipboardData?.setData("text/plain", selection);
      event.preventDefault();
    };
    mount.addEventListener("copy", handleCopy);
    // xterm renders a full-height scrollbar even in the alternate buffer,
    // where there is nothing to drag. Mark the buffer/scrollback state so CSS
    // only offers a rail when it can actually move the viewport.
    const syncViewportState = () => {
      const buffer = terminal.buffer.active;
      const bufferKind = buffer.type === "alternate" ? "alternate" : "normal";
      const hasScrollback =
        bufferKind === "normal" && buffer.baseY > 0 ? "true" : "false";
      if (mount.dataset.buffer !== bufferKind) {
        mount.dataset.buffer = bufferKind;
      }
      if (mount.dataset.scrollback !== hasScrollback) {
        mount.dataset.scrollback = hasScrollback;
      }
    };
    const bufferListener = terminal.buffer.onBufferChange(syncViewportState);
    const writeParsedListener = terminal.onWriteParsed(syncViewportState);
    const scrollListener = terminal.onScroll(syncViewportState);
    syncViewportState();

    let disposed = false;
    let attached = false;
    let booted = false;
    let resizeSettled = false;
    let settleTimer: number | undefined;
    let attachedSeq = 0;
    let instance: number | null = null;
    const pending: Array<{
      bytes: Uint8Array;
      seqStart: number;
      seqEnd: number;
      instance?: number;
    }> = [];
    const PENDING_LIMIT = 4 * 1024 * 1024;
    let pendingBytes = 0;
    const stops: Array<() => void> = [];
    const markBooted = () => {
      if (booted) return;
      booted = true;
      setBooting(false);
    };
    const bootTimer = window.setTimeout(markBooted, 2_500);

    const writeBytes = (
      bytes: Uint8Array,
      seqStart: number,
      seqEnd: number,
      payloadInstance?: number,
    ) => {
      if (!attached) {
        pending.push({ bytes, seqStart, seqEnd, instance: payloadInstance });
        pendingBytes += bytes.length;
        while (pendingBytes > PENDING_LIMIT && pending.length > 1) {
          const dropped = pending.shift();
          pendingBytes -= dropped?.bytes.length ?? 0;
        }
        return;
      }
      if (seqEnd <= attachedSeq) return;
      let data = bytes;
      if (seqStart < attachedSeq) {
        data = bytes.slice(attachedSeq - seqStart);
      }
      attachedSeq = Math.max(attachedSeq, seqEnd);
      if (data.length) {
        terminal.write(data);
        // Keep the boot cover over the initial stale-size repaint. Claude is
        // redrawn by the resize below; reveal only after that has settled.
        if (resizeSettled) markBooted();
      }
    };

    const resize = () => {
      if (disposed || !activeRef.current || !mount.offsetParent) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      void invoke("resize_pty", {
        id,
        cols: terminal.cols,
        rows: terminal.rows,
      }).catch(() => undefined);
    };

    if (activeRef.current) {
      try {
        fit.fit();
      } catch {
        // The panel may still be hidden during its first layout pass.
      }
    }

    void listen<{
      id: string;
      data: string;
      encoding?: string;
      instance?: number;
      seqStart?: number;
      seqEnd?: number;
    }>("pty://data", (event) => {
      if (disposed || event.payload.id !== id) return;
      if (
        instance !== null &&
        typeof event.payload.instance === "number" &&
        event.payload.instance !== instance
      ) {
        return;
      }
      onActivityRef.current?.();
      const bytes =
        event.payload.encoding === "base64"
          ? decodeBase64(event.payload.data)
          : new TextEncoder().encode(event.payload.data);
      const seqStart =
        typeof event.payload.seqStart === "number"
          ? event.payload.seqStart
          : attachedSeq;
      const seqEnd =
        typeof event.payload.seqEnd === "number"
          ? event.payload.seqEnd
          : seqStart + bytes.length;
      writeBytes(bytes, seqStart, seqEnd, event.payload.instance);
    }).then((stop) => {
      if (disposed) stop();
      else stops.push(stop);
    });
    void listen<{ id: string; instance?: number }>("pty://exit", (event) => {
      if (disposed || event.payload.id !== id) return;
      if (
        instance !== null &&
        typeof event.payload.instance === "number" &&
        event.payload.instance !== instance
      ) {
        return;
      }
      // A previous PTY instance can emit its exit after a reconnect/reuse and
      // would otherwise mark the new process as exited. Ask the backend which
      // child is actually current before changing the session chrome.
      void invoke<boolean>("pty_running", { id })
        .catch(() => false)
        .then((running) => {
          if (disposed || running) return;
          markBooted();
          setStatus("exited");
          onExitRef.current?.();
        });
    }).then((stop) => {
      if (disposed) stop();
      else stops.push(stop);
    });

    // Claude's fullscreen TUI runs in the alternate buffer and scrolls its own
    // transcript instead of keeping xterm scrollback. In that buffer xterm's
    // fallback for the wheel is a bare arrow key, which Claude interprets as
    // input-history navigation rather than scrolling. Forward wheel events as
    // SGR mouse reports (Claude's fullscreen scroll path) and fall back to
    // PgUp/PgDn if mouse reporting is unavailable (for example through an
    // older screen build).
    let wheelRemainder = 0;
    let wheelPageRemainder = 0;
    let wheelDirection = 0;
    terminal.attachCustomWheelEventHandler((event) => {
      if (terminal.buffer.active.type !== "alternate") return true;
      if (event.ctrlKey) return true;
      const deltaY = event.deltaY;
      if (!deltaY) return true;

      const screen = mount.querySelector<HTMLElement>(".xterm-screen");
      const rect = screen?.getBoundingClientRect();
      const linePixels =
        rect && terminal.rows > 0
          ? Math.max(8, rect.height / terminal.rows)
          : 18;
      if (event.deltaMode === 2) {
        // Page-mode wheels are rare; one page key is more predictable than a
        // burst of line reports.
        terminal.input(deltaY < 0 ? "\x1b[5~" : "\x1b[6~");
        event.preventDefault();
        return false;
      }

      const direction = deltaY < 0 ? -1 : 1;
      if (wheelDirection !== direction) {
        wheelRemainder = 0;
        wheelPageRemainder = 0;
        wheelDirection = direction;
      }

      // A line-mode event or a large pixel delta is a physical mouse notch:
      // move three lines like a conventional terminal. Trackpads emit many
      // smaller pixel deltas, so accumulate those into whole lines. WebKit's
      // deltas are smaller than Chromium's; do not apply xterm's extra 0.3
      // trackpad damping here or the packaged app feels dead.
      const pixelDelta = Math.abs(deltaY);
      const discrete =
        event.deltaMode === 1 ||
        (event.deltaMode === 0 && pixelDelta >= 40);
      let reports = 0;
      if (discrete) {
        reports =
          event.deltaMode === 1
            ? Math.min(6, Math.max(1, Math.round(pixelDelta)))
            : 3;
        wheelRemainder = 0;
      } else {
        // A modest gain keeps two-finger scrolling responsive while still
        // producing fewer, smoother line reports than raw event forwarding.
        wheelRemainder += (deltaY * 1.4) / linePixels;
        reports = Math.floor(Math.abs(wheelRemainder));
        if (reports > 0) {
          wheelRemainder -= Math.sign(wheelRemainder) * reports;
        }
        reports = Math.min(6, reports);
      }
      if (reports === 0) {
        event.preventDefault();
        return false;
      }

      const mouseReporting = terminal.modes.mouseTrackingMode !== "none";
      if (mouseReporting) {
        let col = 1;
        let row = 1;
        if (rect) {
          const cellWidth = rect.width / terminal.cols;
          const cellHeight = rect.height / terminal.rows;
          if (cellWidth > 0 && cellHeight > 0) {
            col = Math.min(
              terminal.cols,
              Math.max(1, Math.floor((event.clientX - rect.left) / cellWidth) + 1),
            );
            row = Math.min(
              terminal.rows,
              Math.max(1, Math.floor((event.clientY - rect.top) / cellHeight) + 1),
            );
          }
        }
        const button = direction < 0 ? 64 : 65;
        terminal.input(
          `\x1b[<${button};${col};${row}M`.repeat(reports),
        );
      } else {
        // Older multiplexers may not expose mouse reporting. Page keys move a
        // full page, so collect three wheel lines before paging once.
        wheelPageRemainder += direction * reports;
        const pages = Math.min(2, Math.floor(Math.abs(wheelPageRemainder) / 3));
        if (pages > 0) {
          wheelPageRemainder -= direction * pages * 3;
          terminal.input(
            (direction < 0 ? "\x1b[5~" : "\x1b[6~").repeat(pages),
          );
        }
      }
      event.preventDefault();
      return false;
    });

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      if (event.metaKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setSearchOpen(true);
        requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
        return false;
      }
      if (event.key === "Escape" && searchOpenRef.current) {
        event.preventDefault();
        setSearchOpen(false);
        searchAddonRef.current?.clearDecorations();
        setSearchCount(0);
        terminal.focus();
        return false;
      }
      if (event.key === "Enter" && (event.shiftKey || event.altKey)) {
        event.preventDefault();
        terminal.input("\x1b\r");
        return false;
      }
      if (!event.metaKey) return true;
      const key = event.key.toLowerCase();
      if (key === "c") {
        event.preventDefault();
        copyTerminalSelection();
        return false;
      }
      if (key === "v") {
        event.preventDefault();
        void pasteIntoTerminal();
        return false;
      }
      if (key === "a") {
        event.preventDefault();
        terminal.selectAll();
        return false;
      }
      if (key === "k") {
        // Cmd+K belongs to the app command palette. Consume it in xterm so
        // the TUI does not receive it, but let the DOM event reach App.
        return false;
      }
      if (key === "=" || key === "+" || key === "-" || key === "0") {
        const current = terminal.options.fontSize || fontSizeRef.current;
        const next =
          key === "0"
            ? fontSizeRef.current
            : Math.min(20, Math.max(9, current + (key === "-" ? -1 : 1)));
        terminal.options.fontSize = next;
        resize();
        return false;
      }
      return true;
    });

    terminal.onData((data) => {
      onActivityRef.current?.();
      onInputRef.current?.(data);
      void invoke("write_pty", { id, data }).catch(() => undefined);
    });

    const observer = new ResizeObserver(() => resize());
    observer.observe(mount);

    const startFresh = Boolean(newSessionId) && generation === 0;
    void invoke<PtyAttach>("start_pty", {
      id,
      cwd,
      resumeSessionId: startFresh ? null : sessionId || null,
      newSessionId: startFresh ? newSessionId : null,
      cols: terminal.cols,
      rows: terminal.rows,
      restart: generation > 0,
    })
      .then((result) => {
        if (disposed) return;
        const snapshot: PtyAttach = result || {
          reused: false,
          data: "",
          seq: 0,
          cols: terminal.cols,
          rows: terminal.rows,
          running: true,
        };
        if (snapshot.data) {
          terminal.write(decodeBase64(snapshot.data));
        }
        attachedSeq = Number(snapshot.seq) || 0;
        instance =
          typeof snapshot.instance === "number" ? snapshot.instance : null;
        attached = true;
        const replay = pending.splice(0);
        pendingBytes = 0;
        for (const item of replay) {
          if (
            instance !== null &&
            typeof item.instance === "number" &&
            item.instance !== instance
          ) {
            continue;
          }
          writeBytes(item.bytes, item.seqStart, item.seqEnd, item.instance);
        }
        if (!snapshot.running) {
          markBooted();
          setStatus("exited");
        } else {
          // A stale pty://exit from the previous process may have arrived
          // while start_pty was in flight; the fresh snapshot is authoritative.
          setStatus("running");
        }
        // Always fit and signal a resize after attach. A brand-new screen
        // session may redraw at a stale size before the WebView layout has
        // settled; SIGWINCH makes Claude repaint the current TUI cleanly.
        resize();
        requestAnimationFrame(() => {
          resize();
          settleTimer = window.setTimeout(() => {
            resizeSettled = true;
            markBooted();
          }, 90);
        });
      })
      .catch((cause) => {
        if (disposed) return;
        attached = true;
        markBooted();
        setStatus("error");
        terminal.write(`\r\n\x1b[31m${String(cause)}\x1b[0m\r\n`);
      });
    if (activeRef.current) terminal.focus();

    return () => {
      disposed = true;
      window.clearTimeout(bootTimer);
      if (settleTimer !== undefined) window.clearTimeout(settleTimer);
      observer.disconnect();
      mount.removeEventListener("copy", handleCopy);
      stops.forEach((stop) => stop());
      searchResults.dispose();
      titleListener.dispose();
      bufferListener.dispose();
      writeParsedListener.dispose();
      scrollListener.dispose();
      searchAddonRef.current = null;
      terminal.dispose();
      terminalRef.current = null;
      fitRef.current = null;
      // PTY lifetime is owned by the native-session state in App. This lets a
      // WebView reload remount the panel and replay the PTY buffer instead of
      // killing the running Claude process.
    };
  }, [cwd, generation, ptyId, sessionId]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options.fontSize = fontSize;
    terminal.options.scrollback = scrollback;
    terminal.options.cursorStyle = cursorStyle;
    terminal.options.cursorWidth = cursorStyle === "bar" ? 2 : 1;
    terminal.options.cursorBlink = cursorBlink;
    terminal.options.cursorInactiveStyle = cursorStyle;
    mountRef.current?.setAttribute("data-cursor-style", cursorStyle);
    mountRef.current?.setAttribute("data-cursor-blink", String(cursorBlink));
    terminal.options.theme = resolveTerminalTheme(theme, appThemeId);
    try {
      terminal.clearTextureAtlas();
      terminal.refresh(0, Math.max(0, terminal.rows - 1));
    } catch {
      // Renderer refresh is best-effort; options still apply to new frames.
    }
    const frame = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
      } catch {
        return;
      }
      if (activeRef.current) {
        void invoke("resize_pty", {
          id: ptyIdRef.current,
          cols: terminal.cols,
          rows: terminal.rows,
        }).catch(() => undefined);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active, appThemeId, cursorBlink, cursorStyle, fontSize, scrollback, theme]);

  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      const terminal = terminalRef.current;
      const fit = fitRef.current;
      const mount = mountRef.current;
      if (!terminal || !fit || !mount?.offsetParent) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      void invoke("resize_pty", {
        id: ptyIdRef.current,
        cols: terminal.cols,
        rows: terminal.rows,
      }).catch(() => undefined);
      terminal.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active, generation]);

  const runSearch = (direction: "next" | "previous") => {
    const search = searchAddonRef.current;
    if (!search) return;
    if (!searchTerm.trim()) {
      search.clearDecorations();
      setSearchCount(0);
      return;
    }
    if (direction === "next") {
      search.findNext(searchTerm, { incremental: true });
    } else {
      search.findPrevious(searchTerm);
    }
  };

  const openSearch = () => {
    setSearchOpen(true);
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  };

  const previewTheme = resolveTerminalTheme(theme, appThemeId);

  return (
    <div
      className={`pty-panel native-theme-${theme}`}
      style={
        {
          "--term-bg": previewTheme.background,
          "--term-fg": previewTheme.foreground,
        } as CSSProperties
      }
    >
      <div
        className="term-head"
        data-terminal-contextbar
        role="toolbar"
        aria-label={tr("ui.terminal_workspace")}
      >
        {oscTitle ? <span className="term-title">{oscTitle}</span> : null}
        <span className="grow" />
        <button
          className="icon-btn"
          data-terminal-search
          title={tr("ui.search_terminal")}
          onClick={openSearch}
        >
          <Icon name="search" />
        </button>
        {status !== "running" ? (
          <button
            className="btn ghost small"
            onClick={() => setGeneration((value) => value + 1)}
          >
            <Icon name="restore" />
            {tr("ui.reconnect")}
          </button>
        ) : null}
      </div>
      {searchOpen ? (
        <div className="term-search">
          <Icon name="search" />
          <input
            ref={searchInputRef}
            value={searchTerm}
            placeholder={tr("ui.search_terminal")}
            onChange={(event) => {
              setSearchTerm(event.target.value);
              searchAddonRef.current?.findNext(event.target.value, {
                incremental: true,
              });
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                runSearch("next");
              } else if (event.key === "Enter" && event.shiftKey) {
                event.preventDefault();
                runSearch("previous");
              } else if (event.key === "Escape") {
                event.preventDefault();
                setSearchOpen(false);
                searchAddonRef.current?.clearDecorations();
                terminalRef.current?.focus();
              }
            }}
          />
          <span className="term-search-count">
            {searchCount ? `${searchIndex + 1}/${searchCount}` : "0/0"}
          </span>
          <button
            title={tr("ui.search_previous")}
            onClick={() => runSearch("previous")}
          >
            <Icon name="chevron" className="ic rotate-up" />
          </button>
          <button
            title={tr("ui.search_next")}
            onClick={() => runSearch("next")}
          >
            <Icon name="chevron" className="ic rotate-down" />
          </button>
          <button
            title={tr("ui.close")}
            onClick={() => {
              setSearchOpen(false);
              searchAddonRef.current?.clearDecorations();
              terminalRef.current?.focus();
            }}
          >
            <Icon name="x" />
          </button>
        </div>
      ) : null}
      <div className="term-stage">
        <div
          className="term-body"
          ref={mountRef}
          onContextMenu={(event) => {
            event.preventDefault();
            setContextMenu({
              x: Math.min(event.clientX, window.innerWidth - 210),
              y: Math.min(event.clientY, window.innerHeight - 160),
            });
          }}
        />
        {booting && status === "running" ? (
          <div className="term-boot" role="status" aria-live="polite">
            <span className="term-boot-spinner" />
            <span>{tr("ui.native_starting")}</span>
          </div>
        ) : null}
      </div>
      {contextMenu ? (
        <>
          <button
            className="context-backdrop"
            aria-label={tr("ui.close_menu")}
            onClick={() => setContextMenu(null)}
          />
          <div
            className="context-menu terminal-context-menu"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            <button
              disabled={!terminalRef.current?.hasSelection()}
              onClick={() => {
                copyTerminalSelection();
                setContextMenu(null);
              }}
            >
              <Icon name="copy" />
              {tr("ui.copy")}
              <span className="context-shortcut">⌘C</span>
            </button>
            <button
              onClick={() => {
                void pasteIntoTerminal();
                setContextMenu(null);
              }}
            >
              <Icon name="paste" />
              {tr("ui.paste")}
              <span className="context-shortcut">⌘V</span>
            </button>
            <div className="context-sep" />
            <button
              onClick={() => {
                terminalRef.current?.selectAll();
                terminalRef.current?.focus();
                setContextMenu(null);
              }}
            >
              <Icon name="focus" />
              {tr("ui.select_all")}
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
  },
  // Callbacks are intentionally compared by identity only through refs held
  // inside the panel; they capture session ids and stable setters, so an
  // unrelated App render must not force all xterm instances to reconcile.
  (previous, next) =>
    previous.ptyId === next.ptyId &&
    previous.cwd === next.cwd &&
    previous.sessionId === next.sessionId &&
    previous.newSessionId === next.newSessionId &&
    previous.active === next.active &&
    previous.fontSize === next.fontSize &&
    previous.scrollback === next.scrollback &&
    previous.theme === next.theme &&
    previous.cursorStyle === next.cursorStyle &&
    previous.cursorBlink === next.cursorBlink &&
    previous.appThemeId === next.appThemeId,
);
