/// <reference lib="webworker" />
import {
  runGlobalProxyAbmEnsemble,
  type GlobalProxyAbmOptions,
  type GlobalProxyEnsembleResult,
} from "./globalProxyAbm";

export interface ProxyWorkerRequest {
  runId: number;
  options: GlobalProxyAbmOptions & { seeds?: number };
}

export interface ProxyWorkerResponse {
  runId: number;
  done: boolean;
  result: GlobalProxyEnsembleResult;
}

let activeRunId = 0;

self.addEventListener("message", (ev: MessageEvent<ProxyWorkerRequest>) => {
  const { runId, options } = ev.data;
  activeRunId = runId;

  const finalResult = runGlobalProxyAbmEnsemble({
    ...options,
    onProgress: (partial) => {
      if (runId !== activeRunId) return;
      const done = partial.seedsCompleted >= partial.seedsTarget;
      const msg: ProxyWorkerResponse = { runId, done, result: partial };
      self.postMessage(msg);
    },
  });

  if (runId === activeRunId && finalResult.seedsCompleted === 0) {
    self.postMessage({ runId, done: true, result: finalResult } satisfies ProxyWorkerResponse);
  }
});
