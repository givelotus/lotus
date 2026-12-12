"""A small monetary profile and state shared by tests of block rules.

The values are illustrative, chosen so the arithmetic can be followed by
hand. The bootstrap shift is so large that any reserve pays one atom a block,
so the reference subsidy is 1 + 200 = 201. The state is at rest (its
reference work equals its work, the work of the target 0x207fffff) with a
reserve left, so the block built on it pays 201 and its index is exactly 1:
the dust limit is 3 atoms and the fee floor's base rate 3,700 atoms per 1,000
cost units.
"""
from lotus_v2_reference.monetary import MonetaryState, Profile

TOY_PROFILE = Profile(boot_shift=70, dust_limit=3, genesis_tail=200, genesis_work=2,
                      ref_shift=2, index_tail=200)
TOY_STATE = MonetaryState(9, 200, 2, 2 << 2)
