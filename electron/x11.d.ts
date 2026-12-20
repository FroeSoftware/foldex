/**
 * Minimal typings for the `x11` package (pure-JS X11 client), which
 * ships none. Only the surface systemInput.ts uses is declared.
 */
declare module 'x11' {
  export interface XTestExtension {
    KeyPress: number;
    KeyRelease: number;
    ButtonPress: number;
    ButtonRelease: number;
    MotionNotify: number;
    FakeInput: (
      type: number,
      keycode: number,
      time: number,
      wid: number,
      x: number,
      y: number
    ) => void;
  }

  export interface QueryPointerResult {
    rootX: number;
    rootY: number;
  }

  export interface XClient {
    QueryPointer: (
      wid: number,
      cb: (err: Error | null, result: QueryPointerResult) => void
    ) => void;
    WarpPointer: (
      srcWin: number,
      dstWin: number,
      srcX: number,
      srcY: number,
      srcWidth: number,
      srcHeight: number,
      dstX: number,
      dstY: number
    ) => void;
    GetKeyboardMapping: (
      firstKeycode: number,
      count: number,
      cb: (err: Error | null, mapping: number[][]) => void
    ) => void;
    ChangeKeyboardMapping: (
      firstKeycode: number,
      keysymsPerKeycode: number,
      keysyms: number[]
    ) => void;
    require: (
      ext: string,
      cb: (err: Error | null, extension: XTestExtension) => void
    ) => void;
    on: (event: string, cb: (err: Error) => void) => void;
    terminate: () => void;
  }

  export interface XDisplay {
    client: XClient;
    screen: { root: number }[];
    min_keycode: number;
    max_keycode: number;
  }

  export function createClient(
    options: { display: string },
    cb: (err: Error | null, display: XDisplay) => void
  ): XClient;
}
