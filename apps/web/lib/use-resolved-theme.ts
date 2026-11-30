"use client"

import * as React from "react"

function subscribe(onChange: () => void): () => void {
  if (typeof document === "undefined") return () => {}
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  })
  return () => observer.disconnect()
}

function getSnapshot(): "dark" | "light" {
  return document.documentElement.classList.contains("dark") ? "dark" : "light"
}

function getServerSnapshot(): "dark" | "light" {
  return "light"
}

/** Observes the root `.dark` class toggled by ThemeToggle/prefs-init.js. */
export function useResolvedTheme(): "dark" | "light" {
  return React.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
