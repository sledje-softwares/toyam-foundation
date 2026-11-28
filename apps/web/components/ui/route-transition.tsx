"use client";

import { ViewTransition } from "react";

/**
 * Short cross-fade of the page when the route changes (React <ViewTransition>, no config needed in Next 16.4).
 * Used by the template.tsx files under app/(app), which remounts on navigation, so only enter / exit animate: server-action
 * refreshes and filter changes on the same page do not. Off with prefers-reduced-motion (globals.css).
 */
export function RouteTransition({ children }: { children: React.ReactNode }) {
  return (
    <ViewTransition enter="page-fade" exit="page-fade" update="none" default="none">
      <div>{children}</div>
    </ViewTransition>
  );
}
