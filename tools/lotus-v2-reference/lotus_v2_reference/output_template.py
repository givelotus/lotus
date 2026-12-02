"""P03 ENFORCEOUTPUT (0xeb) OutputTemplate: binary format and output matching.

    flags:u8            value bits 0-1, token bits 2-3, paths bits 4-5,
                        burn bit 6, wildcard bit 7
    [value:u64]         iff value mode is EXACT (01) or MIN (10)
    [token_id:h32]      iff token mode is EXACT (10)
    branch_count:u8     0..16 (0 = any count)
    branch_mask:u16     slots pinned to roots carried in the template
    branch_stack_mask:u16  slots pinned to roots popped from the stack
    state_mode:u8       0 none, 1 root in template, 2 root from the stack
    output_mode:u8      0 any output, 1 index in template, 2 index from stack
    [state_root:h32]    iff state_mode == 1 (nonzero)
    [output_index:u16]  iff output_mode == 1
    popcount(branch_mask) x h32, ascending slot order
    [paths: Vec(Vec(CS))]  iff paths mode is EXPLICIT (01)

Integers are little-endian; CompactSize is shortest-form. A malformed
template, including trailing bytes, raises TemplateError.
"""

from dataclasses import dataclass

from .encoding import DecodeError, Output, Reader
from .vm_context import requires_branch

MAX_OUTPUT_BRANCHES = 16
MAX_OUTPUT_PATHS = 16

VALUE_ANY, VALUE_EXACT, VALUE_MIN, VALUE_FROM_STACK = range(4)
TOKEN_ANY, TOKEN_NATIVE, TOKEN_EXACT, TOKEN_SELF = range(4)
PATHS_OMIT, PATHS_EXPLICIT, PATHS_INHERIT = range(3)
STATE_NONE, STATE_TEMPLATE, STATE_STACK = range(3)
OUTPUT_ANY, OUTPUT_TEMPLATE, OUTPUT_STACK = range(3)


class TemplateError(ValueError):
    """The template bytes violate the OutputTemplate format."""


@dataclass(frozen=True)
class OutputTemplate:
    value_mode: int
    token_mode: int
    paths_mode: int
    burn: bool
    wildcard: bool
    value: int
    token_id: bytes
    branch_count: int
    branch_mask: int
    branch_stack_mask: int
    state_mode: int
    output_mode: int
    state_root: bytes
    output_index: int
    branches: tuple[bytes, ...]
    paths: tuple[tuple[int, ...], ...]


def parse_output_template(data: bytes) -> OutputTemplate:
    reader = Reader(data)
    try:
        flags = reader.integer(1)
        value_mode, token_mode = flags & 3, (flags >> 2) & 3
        paths_mode, burn, wildcard = (flags >> 4) & 3, bool(flags & 0x40), bool(flags & 0x80)
        if paths_mode == 3:
            raise TemplateError("template paths mode")
        value = reader.integer(8) if value_mode in (VALUE_EXACT, VALUE_MIN) else 0
        token_id = reader.take(32) if token_mode == TOKEN_EXACT else bytes(32)
        count, mask, stack_mask = reader.integer(1), reader.integer(2), reader.integer(2)
        state_mode, output_mode = reader.integer(1), reader.integer(1)
        if count > MAX_OUTPUT_BRANCHES:
            raise TemplateError("template branch count")
        if state_mode > 2:
            raise TemplateError("template state mode")
        if output_mode > 2:
            raise TemplateError("template output mode")
        if mask & stack_mask:
            raise TemplateError("template mask overlap")
        if count and (mask | stack_mask) >> count:
            raise TemplateError("template mask beyond branch count")
        state_root = bytes(32)
        if state_mode == STATE_TEMPLATE:
            state_root = reader.take(32)
            if state_root == bytes(32):
                raise TemplateError("template zero state root")
        output_index = reader.integer(2) if output_mode == OUTPUT_TEMPLATE else 0
        branches = tuple(reader.take(32) for _ in range(bin(mask).count("1")))
        paths: tuple[tuple[int, ...], ...] = ()
        if paths_mode == PATHS_EXPLICIT:
            path_count = reader.compact_size(max_value=MAX_OUTPUT_PATHS)
            paths = tuple(
                tuple(reader.compact_size(max_value=MAX_OUTPUT_BRANCHES - 1)
                      for _ in range(reader.compact_size(max_value=MAX_OUTPUT_BRANCHES)))
                for _ in range(path_count))
        if reader.remaining:
            raise TemplateError("template trailing bytes")
    except DecodeError as exc:
        raise TemplateError(f"template truncated or malformed: {exc}") from exc
    if burn and paths_mode == PATHS_INHERIT:
        raise TemplateError("template burn inherits paths")
    if burn and paths_mode == PATHS_EXPLICIT and paths:
        raise TemplateError("template burn with paths")
    return OutputTemplate(value_mode, token_mode, paths_mode, burn, wildcard, value,
                          token_id, count, mask, stack_mask, state_mode, output_mode,
                          state_root, output_index, branches, paths)


def static_pins(template: OutputTemplate) -> list[tuple[int, bytes]]:
    """(slot, root) for each branch_mask bit, ascending."""
    slots = [slot for slot in range(16) if template.branch_mask >> slot & 1]
    return list(zip(slots, template.branches))


def output_matches(template: OutputTemplate, output: Output, *, expected_value: int,
                   expected_state: bytes, pins: list[tuple[int, bytes]], self_root: bytes,
                   coin: Output | None) -> bool:
    """Whether `output` satisfies every rule of the template.

    `coin` is the spent coin (required only for INHERIT); `self_root` is the
    active branch root, which in a mint is the token being minted.
    """
    has_token, is_burn, has_state = bool(output.flags & 1), bool(output.flags & 2), bool(output.flags & 4)
    if is_burn != template.burn:
        return False
    if template.value_mode in (VALUE_EXACT, VALUE_FROM_STACK) and output.value != expected_value:
        return False
    if template.value_mode == VALUE_MIN and output.value < expected_value:
        return False
    if template.token_mode == TOKEN_NATIVE and has_token:
        return False
    if template.token_mode == TOKEN_EXACT:
        if template.token_id == bytes(32):
            if has_token:
                return False
        elif not has_token or output.token_id != template.token_id:
            return False
    if template.token_mode == TOKEN_SELF and (not has_token or output.token_id != self_root):
        return False
    if template.branch_count and len(output.branches) != template.branch_count:
        return False
    for slot, root in pins:
        if slot >= len(output.branches) or output.branches[slot] != root:
            return False
    if template.paths_mode == PATHS_OMIT:
        # A burn has no paths, so its pins are compared by slot only.
        if not template.burn and not all(requires_branch(output, root) for _, root in pins):
            return False
    elif template.paths_mode == PATHS_EXPLICIT:
        if tuple(map(tuple, output.paths)) != template.paths:
            return False
    else:
        assert coin is not None
        if (tuple(map(tuple, output.paths)) != tuple(map(tuple, coin.paths))
                or len(output.branches) != len(coin.branches)):
            return False
        if not template.wildcard:
            pinned = {slot for slot, _ in pins}
            if any(i not in pinned and output.branches[i] != coin.branches[i]
                   for i in range(len(output.branches))):
                return False
    if template.state_mode == STATE_NONE:
        return not has_state
    return has_state and output.state_root == expected_state
