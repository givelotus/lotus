"""C12a transaction-wide deferred checks over ENFORCEOUTPUT records.

Each successful invocation contributes its records in staging order; the
caller concatenates them in canonical order (input index, witness index,
staging order). After every required invocation has succeeded, the
transaction is acceptable only if:

1. at most MAX_TX_CLAIM_PAIRS (claim, matching output) pairs were recorded
   ("claim-pairs-exceeded");
2. every HAS_STATE output is covered by a state authorization
   ("state-output-unauthorized");
3. the claims are jointly feasible: claim amounts can be assigned to their
   matching outputs, possibly split, without any output receiving more than
   its value ("output-overclaimed"). This is decided by an exact integer
   maximum flow, never by a greedy allocation.
"""

from collections import deque
from dataclasses import dataclass
from typing import Iterable, Sequence

from .encoding import Output

MAX_TX_CLAIM_PAIRS = 4096


@dataclass(frozen=True)
class OutputClaim:
    amount: int
    matches: tuple[int, ...]


@dataclass(frozen=True)
class StateAuthorization:
    outputs: tuple[int, ...]


Record = OutputClaim | StateAuthorization


class DeferredCheckError(ValueError):
    """A transaction-wide C12a rule rejects; the message is its diagnostic."""


def max_claim_flow(claims: Sequence[OutputClaim], values: Sequence[int]) -> int:
    """Maximum flow source -> claims -> matching outputs -> sink."""
    n_claims, n_outputs = len(claims), len(values)
    source, sink = 0, n_claims + n_outputs + 1
    size = sink + 1
    graph: list[list[int]] = [[] for _ in range(size)]
    to: list[int] = []
    capacity: list[int] = []

    def connect(a: int, b: int, cap: int) -> None:
        graph[a].append(len(to)); to.append(b); capacity.append(cap)
        graph[b].append(len(to)); to.append(a); capacity.append(0)

    for c, claim in enumerate(claims):
        connect(source, 1 + c, claim.amount)
        for j in claim.matches:
            connect(1 + c, 1 + n_claims + j, claim.amount)
    for j, value in enumerate(values):
        connect(1 + n_claims + j, sink, value)

    flow = 0
    while True:
        # Edmonds-Karp: shortest augmenting path by BFS.
        parent_edge = [-1] * size
        parent_edge[source] = -2
        queue = deque([source])
        while queue and parent_edge[sink] == -1:
            node = queue.popleft()
            for edge in graph[node]:
                if capacity[edge] > 0 and parent_edge[to[edge]] == -1:
                    parent_edge[to[edge]] = edge
                    queue.append(to[edge])
        if parent_edge[sink] == -1:
            return flow
        bottleneck, node = None, sink
        while node != source:
            edge = parent_edge[node]
            bottleneck = capacity[edge] if bottleneck is None else min(bottleneck, capacity[edge])
            node = to[edge ^ 1]
        node = sink
        while node != source:
            edge = parent_edge[node]
            capacity[edge] -= bottleneck
            capacity[edge ^ 1] += bottleneck
            node = to[edge ^ 1]
        flow += bottleneck


def check_deferred(records: Iterable[Record], outputs: Sequence[Output]) -> None:
    """Apply the C12a final rules; raise DeferredCheckError on rejection."""
    claims: list[OutputClaim] = []
    authorized: set[int] = set()
    pairs = 0
    for record in records:
        if isinstance(record, OutputClaim):
            if (type(record.amount) is not int or not 0 <= record.amount < 1 << 64
                    or not record.matches
                    or any(type(j) is not int or not 0 <= j < len(outputs) for j in record.matches)):
                raise ValueError("malformed claim record")
            pairs += len(record.matches)
            if pairs > MAX_TX_CLAIM_PAIRS:
                raise DeferredCheckError("claim-pairs-exceeded")
            claims.append(record)
        elif isinstance(record, StateAuthorization):
            if any(type(j) is not int or not 0 <= j < len(outputs) for j in record.outputs):
                raise ValueError("malformed state authorization record")
            authorized.update(record.outputs)
        else:
            raise TypeError("unknown deferred record")
    if any(output.flags & 4 and j not in authorized for j, output in enumerate(outputs)):
        raise DeferredCheckError("state-output-unauthorized")
    claimed = sum(claim.amount for claim in claims)
    if max_claim_flow(claims, [output.value for output in outputs]) != claimed:
        raise DeferredCheckError("output-overclaimed")
