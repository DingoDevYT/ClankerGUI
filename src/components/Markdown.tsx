import { Eye } from "lucide-react";
import { type ComponentProps, isValidElement, memo, type ReactNode, useDeferredValue, useRef } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { activeChat, openArtifact, useApp } from "../lib/store";
import { canPreview, findArtifacts } from "../lib/conversation";
import { openLink } from "../lib/platform";
import { CopyButton, Icon } from "./ui";

function CodeBlock({ children }: { children?: ReactNode }) {
  const pre = useRef<HTMLPreElement>(null);
  const className = isValidElement<ComponentProps<"code">>(children) ? (children.props.className ?? "") : "";
  const language = className.match(/language-(\S+)/)?.[1] ?? "";
  const code = () => pre.current?.textContent?.replace(/\n$/, "") ?? "";
  const preview = () => {
    const artifacts = findArtifacts(activeChat(useApp.getState())?.messages ?? []);
    const match = artifacts.findLast((a) => a.code === code());
    if (match) openArtifact(match.id);
  };
  return (
    <div data-part="code" className="code-block overflow-hidden rounded-2xl bg-surface">
      <div className="flex h-9 items-center gap-1 pr-1.5 pl-3.5 font-sans text-xs text-faint">
        <span className="flex-1">{language}</span>
        {canPreview(language) && (
          <button
            type="button"
            onClick={preview}
            className="flex h-6 items-center gap-1.5 rounded-md px-2 transition-colors hover:bg-hover hover:text-fg"
          >
            <Icon of={Eye} size={13} />
            Preview
          </button>
        )}
        <CopyButton text={code} />
      </div>
      <pre ref={pre}>{children}</pre>
    </div>
  );
}

function Link({ href, children }: { href?: string; children?: ReactNode }) {
  return (
    <a
      href={href}
      title={href}
      onClick={(e) => {
        e.preventDefault();
        if (href) openLink(href);
      }}
    >
      {children}
    </a>
  );
}

const components: Components = {
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  a: ({ href, children }) => <Link href={href}>{children}</Link>,
  // Remote images would let a reply call out to the web just by being shown.
  img: ({ src, alt }) => <Link href={typeof src === "string" ? src : undefined}>{alt || "Image"}</Link>,
  table: ({ children }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  ),
};

const Rendered = memo(({ text }: { text: string }) => (
  <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={components}>
    {text}
  </ReactMarkdown>
));

export const Markdown = memo(({ text, className = "" }: { text: string; className?: string }) => {
  const shown = useDeferredValue(text);
  return (
    <div data-part={className.includes("compact") ? undefined : "answer"} className={`prose selectable ${className}`}>
      <Rendered text={shown} />
    </div>
  );
});
