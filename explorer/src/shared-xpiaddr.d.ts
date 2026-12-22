declare module '*/xpiaddr.js' {
  export function decodeTyped(value: string, hrp: string): { hrp: string; type: number; payload: Uint8Array };
}
