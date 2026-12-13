import { RouteTransition } from "@/components/ui/route-transition";

// Remounts on navigation between this segment's children, so the page cross-fades (components/ui/README-ux.md).
export default function Template({ children }: { children: React.ReactNode }) {
  return <RouteTransition>{children}</RouteTransition>;
}
