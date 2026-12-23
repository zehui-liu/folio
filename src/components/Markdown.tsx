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
import type { ReactNode } from "react";
import {
  ensureHighlighter,
  isHighlighterReady,
  normalizeLanguage,
  highlightCodeSync,
} from "../highlight";

function inline(text: string, keyPrefix: string): ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g);
  return tokens.filter(Boolean).map((token, index) => {
    const key = `${keyPrefix}-${index}`;
    if (token.startsWith("`") && token.endsWith("`")) {
      return <code key={key}>{token.slice(1, -1)}</code>;
    }
    if (token.startsWith("**") && token.endsWith("**")) {
      return <strong key={key}>{token.slice(2, -2)}</strong>;
    }
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
    if (link) {
      const href = link[2].trim();
      if (/^https?:\/\//i.test(href)) {
        return (
          <a key={key} href={href} target="_blank" rel="noreferrer">
            {link[1]}
          </a>
        );
      }
      return <span key={key}>{link[1]}</span>;
    }
    return <span key={key}>{token}</span>;
  });
}

function textBlocks(text: string, keyPrefix: string): ReactNode[] {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let listOrdered = false;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const value = paragraph.join("\n");
    blocks.push(
      <p key={`${keyPrefix}-p-${blocks.length}`}>
        {value.split("\n").map((line, index) => (
          <span key={`${keyPrefix}-line-${index}`}>
            {index > 0 ? <br /> : null}
            {inline(line, `${keyPrefix}-${blocks.length}-${index}`)}
          </span>
        ))}
      </p>,
    );
    paragraph = [];
  };

  const flushList = () => {
    if (!list.length) return;
    const items = list.map((item, index) => (
      <li key={`${keyPrefix}-li-${index}`}>{inline(item, `${keyPrefix}-li-${index}`)}</li>
    ));
    blocks.push(
      listOrdered ? (
        <ol key={`${keyPrefix}-ol-${blocks.length}`}>{items}</ol>
      ) : (
        <ul key={`${keyPrefix}-ul-${blocks.length}`}>{items}</ul>
      ),
    );
    list = [];
  };

  for (const line of lines) {
    if (/^\s*[-*]\s+/.test(line)) {
      flushParagraph();
      if (list.length && listOrdered) flushList();
      listOrdered = false;
      list.push(line.replace(/^\s*[-*]\s+/, ""));
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      flushParagraph();
      if (list.length && !listOrdered) flushList();
      listOrdered = true;
      list.push(line.replace(/^\s*\d+\.\s+/, ""));
      continue;
    }
    flushList();
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph();
      const level = heading[1].length;
      const content = inline(heading[2], `${keyPrefix}-h-${blocks.length}`);
      blocks.push(
        level <= 2 ? (
          <h2 key={`${keyPrefix}-h2-${blocks.length}`}>{content}</h2>
        ) : (
          <h3 key={`${keyPrefix}-h3-${blocks.length}`}>{content}</h3>
        ),
      );
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();
  flushList();
  return blocks;
}

const CodeBlock = memo(function CodeBlock({
  code,
  language,
}: {
  code: string;
  language: string;
}) {
  const normalized = language ? normalizeLanguage(language) : "plaintext";
  const [ready, setReady] = useState(isHighlighterReady);
  const html = useMemo(
    () => highlightCodeSync(code, normalized),
    [code, normalized, ready],
  );
  useEffect(() => {
    if (ready || normalized === "plaintext") return;
    let alive = true;
    void ensureHighlighter()
      .then(() => {
        if (alive) setReady(true);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [normalized, ready]);
  return (
    <div className="code-block">
      {normalized !== "plaintext" ? (
        <span className="code-lang">{normalized}</span>
      ) : null}
      <pre>
        <code
          className="hljs"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </pre>
    </div>
  );
});

export function Markdown({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const fence = /```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = fence.exec(text))) {
    if (match.index > cursor) {
      parts.push(...textBlocks(text.slice(cursor, match.index), `t-${parts.length}`));
    }
    parts.push(
      <CodeBlock
        key={`code-${parts.length}`}
        code={match[2].replace(/\n$/, "")}
        language={match[1]}
      />,
    );
    cursor = match.index + match[0].length;
  }

  if (cursor < text.length) {
    parts.push(...textBlocks(text.slice(cursor), `t-${parts.length}`));
  }

  return <div className="prose">{parts.length ? parts : <p>{text}</p>}</div>;
}

const MemoMarkdown = memo(Markdown);
const STREAMING_MARKDOWN_THRESHOLD = 4000;

type StreamSplit = {
  split: number;
  openCode: boolean;
  codeBody?: string;
};

/**
 * Split streaming markdown into a stable block prefix and a short live tail.
 * Reparsing a growing response in full at 30fps recreates hundreds of DOM
 * nodes; the prefix only updates when a paragraph or code fence completes.
 */
function splitStreamingText(text: string): StreamSplit {
  const fences = [...text.matchAll(/```/g)].map((match) => match.index ?? 0);
  const closed: Array<[number, number]> = [];
  let openStart = -1;
  for (let index = 0; index < fences.length; index += 2) {
    if (index + 1 < fences.length) {
      closed.push([fences[index], fences[index + 1] + 3]);
    } else {
      openStart = fences[index];
    }
  }
  if (openStart >= 0) {
    const lineEnd = text.indexOf("\n", openStart);
    return {
      split: openStart,
      openCode: true,
      codeBody: lineEnd >= 0 ? text.slice(lineEnd + 1) : "",
    };
  }
  let boundary = text.lastIndexOf("\n\n");
  while (
    boundary >= 0 &&
    closed.some(([start, end]) => boundary >= start && boundary < end)
  ) {
    boundary = boundary > 1 ? text.lastIndexOf("\n\n", boundary - 1) : -1;
  }
  if (boundary >= 0) return { split: boundary + 2, openCode: false };
  const lastClosed = closed.length ? closed[closed.length - 1][1] : 0;
  return { split: lastClosed, openCode: false };
}

export function StreamingMarkdown({ text }: { text: string }) {
  const cacheRef = useRef({ split: -1, prefix: "" });
  const stream = splitStreamingText(text);
  if (
    (!stream.openCode && text.length < STREAMING_MARKDOWN_THRESHOLD) ||
    (!stream.split && !stream.openCode)
  ) {
    // Short replies stay fully formatted. Without a block boundary yet, full
    // Markdown is cheaper than flipping the whole response to plain text the
    // moment it crosses the threshold.
    return <Markdown text={text} />;
  }
  if (cacheRef.current.split !== stream.split) {
    cacheRef.current = {
      split: stream.split,
      prefix: stream.split ? text.slice(0, stream.split) : "",
    };
  }
  const prefix = cacheRef.current.prefix;
  const tail = text.slice(stream.split);
  return (
    <>
      {prefix ? <MemoMarkdown text={prefix} /> : null}
      {stream.openCode ? (
        <pre className="stream-code">
          <code>{stream.codeBody}</code>
        </pre>
      ) : tail ? (
        <div className="stream-tail">{tail}</div>
      ) : null}
    </>
  );
}
