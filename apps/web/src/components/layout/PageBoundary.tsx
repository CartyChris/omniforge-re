import { Component, type ReactNode } from "react";
import { House, RefreshCw, TriangleAlert } from "lucide-react";
import { Button, EmptyState } from "@/components/ui/primitives";
import { isChunkLoadError } from "@/lib/utils";

/** Keeps one page's crash (or a page file that no longer exists after a deploy) inside the page area: the rest of the app stays usable. */
export class PageBoundary extends Component<{ resetKey: string; children?: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(e: unknown) { return { error: e instanceof Error ? e : new Error(String(e)) }; }
  componentDidUpdate(prev: { resetKey: string }) { if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null }); }
  render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    // a failed import() stays failed until the page is reloaded, so "Try again" would do nothing there
    const stale = isChunkLoadError(e);
    return (
      <div role="alert" data-testid="page-error">
        <EmptyState icon={<TriangleAlert className="size-5" />} title={stale ? "This page could not be loaded" : "This page stopped working"}
          body={stale ? "OmniForge RE may have been updated since you opened it, or the connection dropped. Reload to get the current version." : <>The rest of the app still works. <span className="mt-2 block break-words font-mono text-xs">{e.message}</span></>}
          action={<div className="flex flex-wrap justify-center gap-2">
            {!stale && <Button variant="primary" onClick={() => this.setState({ error: null })}>Try again</Button>}
            <Button variant={stale ? "primary" : "secondary"} icon={<RefreshCw className="size-4" />} onClick={() => window.location.reload()}>Reload</Button>
            <Button variant="ghost" icon={<House className="size-4" />} onClick={() => { window.location.hash = "#/"; this.setState({ error: null }); }}>Go to the dashboard</Button>
          </div>} />
      </div>
    );
  }
}
