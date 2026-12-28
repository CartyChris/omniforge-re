/** The parts of noVNC 1.7 that the virtual machine screen uses (the package ships no types). */
declare module "@novnc/novnc" {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string | WebSocket, options?: { shared?: boolean; credentials?: Record<string, string> });
    scaleViewport: boolean; background: string; viewOnly: boolean;
    disconnect(): void; focus(): void; sendCtrlAltDel(): void;
  }
}
