// ENFORCEOUTPUT templates. The language has no template constructor, so every
// stateful contract spells the binary OutputTemplate by hand (compiler gap).
//
// Successor that keeps the spent coin's branches and paths (INHERIT), native,
// exact value, at output `idx`, carrying state `st`.
function self_state_tpl(value: Amount, idx: Int, st: StateRoot): Bytes(8192) {
    return cat(
        cat(cat(num2bin(37, 1), num2bin(value, 8)), cat(num2bin(0, 1), cat(num2bin(0, 2), num2bin(0, 2)))),
        cat(cat(num2bin(1, 1), num2bin(1, 1)), cat(bytes32(st), num2bin(idx, 2)))
    );
}

// Output `idx` with exactly one branch `root`, path [[0]], native, exact value, state `st`.
function pinned_state_tpl(value: Amount, idx: Int, root: BranchRoot, st: StateRoot): Bytes(8192) {
    return cat(
        cat(
            cat(cat(num2bin(21, 1), num2bin(value, 8)), num2bin(1, 1)),
            cat(cat(num2bin(1, 2), num2bin(0, 2)), cat(num2bin(1, 1), num2bin(1, 1)))
        ),
        cat(
            cat(bytes32(st), num2bin(idx, 2)),
            cat(bytes32(root), cat(num2bin(1, 1), cat(num2bin(1, 1), num2bin(0, 1))))
        )
    );
}

// enforce_output takes an Int claim and refuses Amount (compiler gap).
function to_int(a: Amount): Int {
    return bin2num(num2bin(a, 16));
}
