"use client"

import MDEditor, { commands, type ICommand } from "@uiw/react-md-editor/nohighlight"
import "@uiw/react-md-editor/markdown-editor.css"
import { QUOTATION_CONTENT_LIMITS } from "@/lib/quotation-content"

const underline: ICommand = {
  name: "underline",
  keyCommand: "underline",
  buttonProps: { "aria-label": "Underline selection", title: "Underline" },
  icon: <span className="underline">U</span>,
  execute: (state, api) => api.replaceSelection(`++${state.selectedText || "text"}++`),
}

const formattingCommands: ICommand[] = [
  commands.bold,
  commands.italic,
  underline,
  commands.strikethrough,
  commands.divider,
  commands.title,
  commands.unorderedListCommand,
  commands.orderedListCommand,
  commands.link,
]

export default function QuotationMarkdownEditorClient({
  value,
  onChange,
  onBlur,
  label,
  placeholder,
  height = 180,
}: {
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  label: string
  placeholder?: string
  height?: number
}) {
  return (
    <MDEditor
      value={value}
      onChange={(next) => onChange(next ?? "")}
      preview="edit"
      commands={formattingCommands}
      extraCommands={[]}
      height={height}
      minHeight={130}
      visibleDragbar
      textareaProps={{
        "aria-label": label,
        onBlur,
        placeholder,
        maxLength: QUOTATION_CONTENT_LIMITS.lineDescription,
      }}
    />
  )
}
