import { resolveCommitmentProfile, type CommitmentProfile } from './compiler.js';

const PROFILE_FLAG = '--commitment-profile';
const INLINE_PROFILE = `${PROFILE_FLAG}=`;

export function takeCommitmentProfile(rawArgs: readonly string[]): {
  args: string[];
  commitmentProfile?: CommitmentProfile;
} {
  const args: string[] = [];
  let commitmentProfile: CommitmentProfile | undefined;
  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]!;
    if (arg !== PROFILE_FLAG && !arg.startsWith(INLINE_PROFILE)) {
      args.push(arg);
      continue;
    }
    if (commitmentProfile !== undefined) throw new Error(`duplicate option ${PROFILE_FLAG}`);
    const value = arg === PROFILE_FLAG ? rawArgs[++i] : arg.slice(INLINE_PROFILE.length);
    if (!value || value.startsWith('--')) throw new Error(`${PROFILE_FLAG} requires commissioned or reset`);
    commitmentProfile = resolveCommitmentProfile(value);
  }
  return { args, commitmentProfile };
}
