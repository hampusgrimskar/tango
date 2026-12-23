import { memo, use, type ComponentProps, type JSX } from "react"
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown"
import remarkGfm from "remark-gfm"

import { HighlightedCode } from "@/components/highlighted-code"
import { LocalImage, ReplyImages } from "@/components/image-thumb"
import { WebLink } from "@/components/web-link"
import { isLocalPath } from "@/lib/image-paths"
import { PathLinkContext } from "@/lib/path-links"
import { HtmlBlock, MermaidBlock } from "@/components/rich-blocks"
import { cn } from "@/lib/utils"

/** A Markdown element with our classes; drops react-markdown's `node` (not a DOM attribute). */
function styled<Tag extends keyof JSX.IntrinsicElements>(
  Tag: Tag,
  base: string,
  extra?: Partial<ComponentProps<Tag>>
) {
  return function MarkdownElement({
    node,
    className,
    ...props
  }: ComponentProps<Tag> & ExtraProps) {
    void node
    const Element = Tag as React.ElementType
    return <Element className={cn(base, className)} {...extra} {...props} />
  }
}

type HastNode = NonNullable<ExtraProps["node"]>["children"][number]

/** The text of a hast node (the source of a code block). */
function textOf(node: HastNode): string {
  if (node.type === "text") return node.value
  return "children" in node ? node.children.map(textOf).join("") : ""
}

/** "mermaid" for ```mermaid, etc.; null if the <pre> is not a fenced block with a language. */
function fenceLanguage(node: ExtraProps["node"]) {
  const code = node?.children[0]
  if (code?.type !== "element" || code.tagName !== "code") return null
  const classes = code.properties.className
  const language = Array.isArray(classes)
    ? classes.map(String).find((c) => c.startsWith("language-"))
    : undefined
  return language ? { language: language.slice("language-".length), source: textOf(code) } : null
}

const CodeBlock = styled(
  "pre",
  "overflow-x-auto rounded-lg bg-tg-code p-3 font-mono plain:border plain:border-tg-line-subtle text-(length:--code-size) leading-relaxed [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-(length:--code-size)"
)

/** ```mermaid and ```html blocks are rendered (see rich-blocks.tsx); others stay code. */
function Pre(props: ComponentProps<"pre"> & ExtraProps) {
  const fence = fenceLanguage(props.node)
  // The fence ends with a newline that is not part of the source.
  const source = fence?.source.replace(/\n$/, "") ?? ""
  if (fence?.language === "mermaid") return <MermaidBlock code={source} />
  if (fence?.language === "html") return <HtmlBlock code={source} />
  // Other fenced blocks with a language are coloured (Shiki, loaded when first needed).
  if (fence) {
    return (
      <CodeBlock {...props}>
        <HighlightedCode code={source} language={fence.language} />
      </CodeBlock>
    )
  }
  return <CodeBlock {...props} />
}

/** A file or folder the reply links to: a click opens it and bookmarks it. A span, not a <button>: a button is one box and does not wrap with the text around it. */
function PathLink({ path, onOpen, children }: { path: string; onOpen: (path: string) => void; children: React.ReactNode }) {
  return (
    <span
      role="button"
      tabIndex={0}
      title={`Open and bookmark ${path}`}
      onClick={() => onOpen(path)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return
        event.preventDefault()
        onOpen(path)
      }}
      className="rounded text-tg-link underline decoration-tg-link/50 underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      {children}
    </span>
  )
}

/** A link to a file or folder ([spec.md](/abs/spec.md)) opens it; other links are web links. */
function Link(props: ComponentProps<"a"> & ExtraProps) {
  const { node, ...anchor } = props
  void node
  const openPath = use(PathLinkContext)
  const href = props.href
  const target = href ? safeDecode(href).replace(/^file:\/\//, "") : ""
  if (!openPath || !target || target.startsWith("#") || !isLocalPath(target)) return <WebLink {...anchor} />
  return (
    <PathLink path={target} onOpen={openPath}>
      {props.children}
    </PathLink>
  )
}

/** "%20" and the like decoded; the text as it is if it is not valid. */
function safeDecode(text: string) {
  try {
    return decodeURI(text)
  } catch {
    return text
  }
}

// Element styles for agent replies. react-markdown renders no raw HTML and drops unsafe URLs
// (e.g. javascript:), so agent text cannot inject markup; ```html blocks are shown in a
// sandboxed iframe instead (HtmlBlock).
const components: Components = {
  p: styled("p", "leading-relaxed"),
  h1: styled("h1", "text-lg font-semibold"),
  h2: styled("h2", "text-base font-semibold"),
  h3: styled("h3", "font-semibold"),
  h4: styled("h4", "font-medium"),
  ul: styled("ul", "list-disc space-y-1 pl-5"),
  ol: styled("ol", "list-decimal space-y-1 pl-5"),
  li: styled("li", "leading-relaxed"),
  blockquote: styled("blockquote", "border-l-2 pl-3 text-muted-foreground"),
  hr: styled("hr", "border-border"),
  a: Link,
  // Inline code; code inside <pre> is restyled by the pre rule.
  code: styled("code", "rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]"),
  pre: Pre,
  // ![alt](path): an image file on this computer is loaded through the server.
  img: function MarkdownImage({ node, src, alt, ...props }: ComponentProps<"img"> & ExtraProps) {
    void node
    if (typeof src === "string" && src && isLocalPath(src)) return <LocalImage path={src} alt={alt} />
    return <img src={src} alt={alt} className="max-h-96 max-w-full rounded-md border" {...props} />
  },
  table: styled("table", "w-full border-collapse text-left plain:tabular-nums"),
  th: styled("th", "border px-2 py-1 font-medium plain:border-x-0 plain:border-t-0 plain:py-1.5 plain:pr-6 plain:pl-0 plain:text-muted-foreground"),
  td: styled("td", "border px-2 py-1 align-top plain:border-x-0 plain:border-t-0 plain:border-tg-line-subtle plain:py-1.5 plain:pr-6 plain:pl-0"),
}

/**
 * Renders an agent reply (Markdown, GitHub flavor: tables, task lists, strikethrough). With
 * `images`, the image files it names are shown below it.
 */
export const Markdown = memo(function Markdown({ text, images }: { text: string; images?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 break-words [&_.task-list-item_input]:mr-1.5 [&_.task-list-item_input]:align-middle [&_table]:block [&_table]:overflow-x-auto plain:[&_tbody_tr:last-child_td]:border-b-0 [&_ul.contains-task-list]:list-none [&_ul.contains-task-list]:pl-0">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
      {images && <ReplyImages text={text} />}
    </div>
  )
})
