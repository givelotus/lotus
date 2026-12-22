// Prints the node's static charge of one invocation under the approved cost
// schedule: script bytes plus the size pass of src/lotus_v2/vm_cost.inc.
// It includes vm.cpp to reach the size pass, which has no public entry point.
//
// One case per line on standard input: SCRIPTHEX SIZES INPUTS OUTPUTS [OUTPUT_RECORD_BYTES], where
// SIZES is a comma-separated list of argument sizes or "-". Each line prints
// Optional "wire HEX" decodes a transaction. Prefix an invocation with
// "run " for execution status and the transaction-level charge. Otherwise print
// the charge, AUTO for a script that succeeds on scan, or ERR and the reason.
// See generate.mjs for how to build it against a lotusd checkout.
#include "lotus_v2/vm.cpp"

#include <iostream>
#include <sstream>

namespace lotus::v2 {
const DeferredKindKey kStateAuthorizationKind{"state-authorization"};
const DeferredKindKey kOutputClaimsKind{"output-claims"};

std::string ChargeLine(const std::string &line) {
    std::istringstream in(line);
    std::string hex, sizes;
    unsigned inputs = 0, outputs = 0;
    in >> hex;
    const bool wire = hex == "wire";
    const bool run = hex == "run";
    if (wire || run) in >> hex;
    std::vector<uint8_t> script;
    for (size_t i = 0; i + 1 < hex.size(); i += 2)
        script.push_back(uint8_t(std::stoul(hex.substr(i, 2), nullptr, 16)));
    if (wire) {
        Transaction tx;
        std::string error;
        if (!DecodeTransaction(script, DefaultTxProfile, tx, error))
            return "ERR " + error;
        return "outputs " + std::to_string(tx.outputs.size());
    }
    in >> sizes >> inputs >> outputs;
    std::vector<VmBytes> args;
    if (sizes != "-") {
        std::istringstream list(sizes);
        std::string item;
        while (std::getline(list, item, ','))
            args.emplace_back(std::stoul(item), 0);
    }
    const VmProfile vm{10000, 65535, 8192, 1000, 1000, 65536, 64, 1000000};
    VmCostProfile cost = ApprovedVmCostProfile(VmCostUnits(1) << 40);
    if (run) {
        Transaction tx;
        auto &input = tx.inputs.emplace_back();
        input.flags = 1;
        auto &witness = input.witnesses.emplace_back();
        witness.script = script;
        witness.arguments = args;
        auto &output = tx.outputs.emplace_back();
        output.value = 1;
        output.branches.emplace_back().fill(2);
        output.paths = {{0}};
        VmCostUnits charge = 0;
        std::string error;
        if (!TransactionStaticInvocationCost(tx, DefaultTxProfile, vm, cost,
                                             charge, error))
            return "ERR " + error;
        const auto result = EvaluateVmCharged(script, args, vm, cost, 1, 1);
        const auto status = result.invocation.status;
        if (status != VmStatus::Invalid && status != VmStatus::Success &&
            status != VmStatus::AutomaticSuccess)
            return "ERR " + result.invocation.error;
        return (status == VmStatus::Invalid ? "invalid " : "valid ") +
               std::to_string(uint64_t(charge));
    }
    if (script.size() > vm.max_script_bytes) return "ERR script limit";
    size_t record_bytes;
    if (in >> record_bytes) cost.field_sizes[0xe7] = {record_bytes};
    try {
        std::vector<Instruction> code;
        if (Scan(script, vm, code, false, false)) return "AUTO";
        Structure(code, vm);
        const VmCostUnits charge = CostAdd(
            script.size(),
            SizePass(code, vm, cost, script.size(), inputs, outputs)
                .Charge(args, false),
            cost);
        return std::to_string(uint64_t(charge));
    } catch (const std::exception &e) {
        return std::string("ERR ") + e.what();
    }
}
} // namespace lotus::v2

// Batch signature randomizers are linked in but never drawn by the size pass.
void GetStrongRandBytes(Span<unsigned char> bytes) noexcept {
    for (auto &b : bytes) b = 0;
}

int main() {
    std::string line;
    while (std::getline(std::cin, line))
        std::cout << lotus::v2::ChargeLine(line) << '\n';
}
