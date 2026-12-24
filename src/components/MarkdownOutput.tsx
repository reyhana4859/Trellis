import React from "react";

interface MarkdownOutputProps {
  content: string;
  compact?: boolean;
}

function renderInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      parts.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 text-[12px] font-mono bg-slate-100 text-slate-800 rounded"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(
        <strong key={key++} className="font-semibold text-slate-900">
          {token.slice(2, -2)}
        </strong>
      );
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

/**
 * Safe React JSX markdown renderer (strictly avoids dangerouslySetInnerHTML).
 */
export const MarkdownOutput: React.FC<MarkdownOutputProps> = ({ content, compact = false }) => {
  if (!content) {
    return null;
  }

  const blocks: React.ReactNode[] = [];
  const segments = content.split(/(```[\s\S]*?```)/g);

  segments.forEach((segment, segIdx) => {
    if (segment.startsWith("```") && segment.endsWith("```")) {
      const inner = segment.slice(3, -3);
      const newlineIdx = inner.indexOf("\n");
      const lang = newlineIdx > -1 ? inner.slice(0, newlineIdx).trim() : "";
      const codeBody = newlineIdx > -1 ? inner.slice(newlineIdx + 1) : inner;

      blocks.push(
        <div
          key={`code-${segIdx}`}
          className="my-3 rounded-lg border border-slate-200 bg-slate-900 text-slate-100 overflow-hidden"
        >
          {lang && (
            <div className="px-3 py-1.5 border-b border-slate-800 text-[11px] font-mono text-slate-400">
              {lang}
            </div>
          )}
          <pre className="p-3.5 text-xs font-mono leading-relaxed overflow-x-auto">
            <code>{codeBody.trimEnd()}</code>
          </pre>
        </div>
      );
      return;
    }

    const lines = segment.split("\n");
    let listItems: string[] = [];

    const flushList = (keySuffix: string) => {
      if (listItems.length === 0) return;
      blocks.push(
        <ul
          key={`list-${segIdx}-${keySuffix}`}
          className={`my-2 space-y-1.5 pl-5 list-disc text-slate-700 ${
            compact ? "text-[13px]" : "text-sm"
          } leading-relaxed`}
        >
          {listItems.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </ul>
      );
      listItems = [];
    };

    lines.forEach((rawLine, lineIdx) => {
      const line = rawLine.trim();
      if (!line) {
        flushList(`blank-${lineIdx}`);
        return;
      }

      if (line.startsWith("### ")) {
        flushList(`h3-${lineIdx}`);
        blocks.push(
          <h4
            key={`h3-${segIdx}-${lineIdx}`}
            className="mt-4 mb-1.5 text-sm font-semibold text-slate-900"
          >
            {renderInline(line.slice(4))}
          </h4>
        );
        return;
      }

      if (line.startsWith("## ")) {
        flushList(`h2-${lineIdx}`);
        blocks.push(
          <h3
            key={`h2-${segIdx}-${lineIdx}`}
            className="mt-5 mb-2 text-base font-semibold text-slate-900"
          >
            {renderInline(line.slice(3))}
          </h3>
        );
        return;
      }

      if (line.startsWith("# ")) {
        flushList(`h1-${lineIdx}`);
        blocks.push(
          <h2
            key={`h1-${segIdx}-${lineIdx}`}
            className="mt-4 mb-2 text-lg font-semibold text-slate-900"
          >
            {renderInline(line.slice(2))}
          </h2>
        );
        return;
      }

      if (/^[-*]\s+/.test(line) || /^\d+\.\s+/.test(line)) {
        listItems.push(line.replace(/^([-*]|\d+\.)\s+/, ""));
        return;
      }

      flushList(`p-${lineIdx}`);
      blocks.push(
        <p
          key={`p-${segIdx}-${lineIdx}`}
          className={`my-2 text-slate-700 ${compact ? "text-[13px]" : "text-sm"} leading-relaxed`}
        >
          {renderInline(line)}
        </p>
      );
    });

    flushList("end");
  });

  return <div className="max-w-none">{blocks}</div>;
};
