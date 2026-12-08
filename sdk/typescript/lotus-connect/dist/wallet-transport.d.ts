import { type AuthWalletOptions } from './wallet.ts';
export declare function handshakeAck(): {
    protocol: string;
    type: string;
    methods: ("wallet_authenticate" | "wallet_disconnect")[];
    authTag: string;
};
export declare function isHandshakeInit(data: unknown): boolean;
export interface ServeAuthPortOptions extends AuthWalletOptions {
    readonly verifiedOrigin: string;
    readonly onClose?: () => void;
    readonly single?: boolean;
}
export declare function serveAuthPort(port: MessagePort, options: ServeAuthPortOptions): () => void;
export declare function acceptOpenerHandshake(win: Window, onHandshake: (handshake: {
    origin: string;
    port: MessagePort;
    requestedChains: readonly unknown[];
}) => void): () => void;
