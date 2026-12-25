declare module '*/xpiaddr.js' {
  export function encodeTyped(hrp: string, payload: Uint8Array, type: number): string;
  export function decodeTyped(value: string, hrp: string): { hrp: string; type: number; payload: Uint8Array };
}
