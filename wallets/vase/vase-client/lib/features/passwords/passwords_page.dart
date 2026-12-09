import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:pointycastle/digests/sha256.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/lotus_tokens.dart';
import 'package:vase/features/passwords/password_derivation.dart';
import 'package:vase/features/passwords/password_rules.dart';
import 'package:vase/features/passwords/password_vault.dart';
import 'package:vase/features/wallet/wallet_model.dart';

const String _encryptedVaultStorageKey = 'vase.passwords.vault.v1';

/// Derives a 32-byte deterministic seed key from the unlocked wallet mnemonic.
Uint8List derivePasswordMasterSeedFromMnemonic(String mnemonic) {
  final normalized = mnemonic.trim().toLowerCase();
  final digest = SHA256Digest();
  return digest.process(
    Uint8List.fromList(utf8.encode('vase-password-seed/v1:$normalized')),
  );
}

class PasswordsPage extends StatefulWidget {
  const PasswordsPage({super.key, this.storage, this.masterSeedOverride});

  final FlutterSecureStorage? storage;
  final Uint8List? masterSeedOverride;

  @override
  State<PasswordsPage> createState() => _PasswordsPageState();
}

class _PasswordsPageState extends State<PasswordsPage> {
  final TextEditingController _searchController = TextEditingController();
  final Set<int> _revealedIndices = <int>{};
  List<PasswordRecipe> _recipes = <PasswordRecipe>[];
  bool _loading = true;
  String? _error;

  FlutterSecureStorage get _storage =>
      widget.storage ?? const FlutterSecureStorage();

  Uint8List? _resolveMasterSeed() {
    if (widget.masterSeedOverride != null) return widget.masterSeedOverride;
    try {
      final wallet = context.read<WalletModel>();
      final seed = wallet.seed;
      if (seed != null && seed.trim().isNotEmpty) {
        return derivePasswordMasterSeedFromMnemonic(seed);
      }
    } catch (_) {
      // WalletModel not provided in isolated widget tests
    }
    return null;
  }

  @override
  void initState() {
    super.initState();
    _loadRecipes();
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _loadRecipes() async {
    final seed = _resolveMasterSeed();
    if (seed == null) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = 'Unlock or create a wallet seed to derive site passwords.';
        });
      }
      return;
    }
    try {
      final raw = await _storage.read(key: _encryptedVaultStorageKey);
      if (raw != null && raw.isNotEmpty) {
        final vault = EncryptedRecipeVault.fromJson(
          jsonDecode(raw) as Map<String, dynamic>,
        );
        final decoded = decryptRecipeVault(seed, vault);
        if (mounted) {
          setState(() {
            _recipes = decoded;
            _loading = false;
          });
        }
        return;
      }
    } catch (_) {
      // Corrupt or empty vault starts clean
    }
    if (mounted) {
      setState(() {
        _loading = false;
      });
    }
  }

  Future<void> _persistRecipes(List<PasswordRecipe> next) async {
    final seed = _resolveMasterSeed();
    if (seed == null) return;
    final vault = encryptRecipeVault(seed, next);
    await _storage.write(
      key: _encryptedVaultStorageKey,
      value: jsonEncode(vault.toJson()),
    );
    if (mounted) {
      setState(() {
        _recipes = next;
      });
    }
  }

  Future<void> _showAddRecipeDialog() async {
    final originController = TextEditingController();
    final userController = TextEditingController();
    final lengthController = TextEditingController(text: '20');
    final disallowedController = TextEditingController();
    var passphraseMode = false;

    final created = await showDialog<PasswordRecipe>(
      context: context,
      builder: (context) {
        return StatefulBuilder(
          builder: (context, setDialogState) {
            return AlertDialog(
              backgroundColor: LotusTokens.darkSurfacePaper,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(LotusTokens.radiusXl),
                side: const BorderSide(color: LotusTokens.darkBorderDefault),
              ),
              title: const Text(
                'Add Site Password',
                style: TextStyle(color: LotusTokens.darkInkPrimary),
              ),
              content: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    TextField(
                      key: const Key('password-origin-input'),
                      controller: originController,
                      decoration: const InputDecoration(
                        labelText: 'Site domain (e.g. github.com)',
                      ),
                    ),
                    const SizedBox(height: LotusTokens.space3),
                    TextField(
                      key: const Key('password-username-input'),
                      controller: userController,
                      decoration: const InputDecoration(
                        labelText: 'Username or email',
                      ),
                    ),
                    const SizedBox(height: LotusTokens.space3),
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: const Text(
                        'Passphrase mode',
                        style: TextStyle(fontSize: LotusTokens.fontSizeSm),
                      ),
                      value: passphraseMode,
                      activeThumbColor: LotusTokens.darkAccentPrimary,
                      onChanged: (v) => setDialogState(() => passphraseMode = v),
                    ),
                    if (!passphraseMode) ...[
                      TextField(
                        controller: lengthController,
                        keyboardType: TextInputType.number,
                        decoration: const InputDecoration(
                          labelText: 'Length (optional override)',
                        ),
                      ),
                      const SizedBox(height: LotusTokens.space2),
                      TextField(
                        controller: disallowedController,
                        decoration: const InputDecoration(
                          labelText: 'Disallowed chars (optional)',
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: const Text('Cancel'),
                ),
                FilledButton(
                  key: const Key('password-save-btn'),
                  style: FilledButton.styleFrom(
                    backgroundColor: LotusTokens.darkAccentPrimary,
                    foregroundColor: LotusTokens.darkInkOnAccent,
                  ),
                  onPressed: () {
                    final rawOrigin = originController.text.trim();
                    if (rawOrigin.isEmpty) return;
                    final normalized = normalizeOrigin(rawOrigin);
                    final baseRules = passphraseMode
                        ? const PasswordRules(
                            mode: 'passphrase',
                            wordCount: 5,
                            separator: '-',
                          )
                        : getDefaultSiteRules(normalized);
                    final parsedLen = int.tryParse(lengthController.text.trim());
                    final rules = passphraseMode
                        ? baseRules
                        : baseRules.copyWith(
                            length: parsedLen != null && parsedLen >= 8
                                ? parsedLen.clamp(
                                    baseRules.minLength ?? 8,
                                    baseRules.maxLength ?? 64,
                                  )
                                : null,
                            disallowed: disallowedController.text.isNotEmpty
                                ? disallowedController.text
                                : null,
                          );
                    Navigator.of(context).pop(
                      PasswordRecipe(
                        origin: normalized,
                        username: userController.text.trim(),
                        counter: 1,
                        rules: rules,
                        updatedAt: DateTime.now().toUtc().toIso8601String(),
                      ),
                    );
                  },
                  child: const Text('Save'),
                ),
              ],
            );
          },
        );
      },
    );

    if (created != null) {
      await _persistRecipes(<PasswordRecipe>[created, ..._recipes]);
    }
  }

  @override
  Widget build(BuildContext context) {
    final seed = _resolveMasterSeed();
    final query = _searchController.text.trim().toLowerCase();
    final indexed = <({int idx, PasswordRecipe recipe})>[];
    for (var i = 0; i < _recipes.length; i++) {
      final r = _recipes[i];
      if (query.isEmpty ||
          r.origin.toLowerCase().contains(query) ||
          r.username.toLowerCase().contains(query)) {
        indexed.add((idx: i, recipe: r));
      }
    }

    return Scaffold(
      backgroundColor: LotusTokens.darkSurfaceBg,
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        elevation: 0,
        title: const Text('Passwords', style: TextStyle(fontSize: 20)),
        centerTitle: true,
        actions: [
          IconButton(
            key: const Key('add-password-recipe-btn'),
            tooltip: 'Add site',
            onPressed: seed == null ? null : _showAddRecipeDialog,
            icon: const Icon(Icons.add, color: LotusTokens.darkAccentPrimary),
          ),
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : _error != null
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(LotusTokens.space6),
                    child: Text(
                      _error!,
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: LotusTokens.darkInkMuted),
                    ),
                  ),
                )
              : Column(
                  children: [
                    Padding(
                      padding: const EdgeInsets.fromLTRB(
                        LotusTokens.space4,
                        LotusTokens.space2,
                        LotusTokens.space4,
                        LotusTokens.space3,
                      ),
                      child: TextField(
                        controller: _searchController,
                        onChanged: (_) => setState(() {}),
                        decoration: InputDecoration(
                          hintText: 'Search sites or usernames',
                          prefixIcon: const Icon(Icons.search),
                          filled: true,
                          fillColor: LotusTokens.darkSurfacePaper,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(
                              LotusTokens.radiusLg,
                            ),
                            borderSide: const BorderSide(
                              color: LotusTokens.darkBorderDefault,
                            ),
                          ),
                        ),
                      ),
                    ),
                    Expanded(
                      child: indexed.isEmpty
                          ? const Center(
                              child: Text(
                                'No site recipes yet. Tap + to derive a deterministic password.',
                                textAlign: TextAlign.center,
                                style: TextStyle(
                                  color: LotusTokens.darkInkMuted,
                                  fontSize: LotusTokens.fontSizeSm,
                                ),
                              ),
                            )
                          : ListView.separated(
                              padding: const EdgeInsets.symmetric(
                                horizontal: LotusTokens.space4,
                                vertical: LotusTokens.space2,
                              ),
                              itemCount: indexed.length,
                              separatorBuilder: (_, _) =>
                                  const SizedBox(height: LotusTokens.space3),
                              itemBuilder: (context, pos) {
                                final item = indexed[pos];
                                final recipe = item.recipe;
                                final revealed = _revealedIndices.contains(
                                  item.idx,
                                );
                                final derived = deriveSitePassword(
                                  masterSeed: seed!,
                                  origin: recipe.origin,
                                  username: recipe.username,
                                  counter: recipe.counter,
                                  rules: recipe.rules,
                                );
                                return Container(
                                  decoration: BoxDecoration(
                                    color: LotusTokens.darkSurfacePaper,
                                    borderRadius: BorderRadius.circular(
                                      LotusTokens.radiusLg,
                                    ),
                                    border: Border.all(
                                      color: LotusTokens.darkBorderDefault,
                                    ),
                                  ),
                                  padding: const EdgeInsets.all(
                                    LotusTokens.space4,
                                  ),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Row(
                                        children: [
                                          Expanded(
                                            child: Text(
                                              recipe.origin,
                                              style: const TextStyle(
                                                color:
                                                    LotusTokens.darkInkPrimary,
                                                fontSize:
                                                    LotusTokens.fontSizeBase,
                                                fontWeight: FontWeight.w700,
                                              ),
                                            ),
                                          ),
                                          Container(
                                            padding: const EdgeInsets.symmetric(
                                              horizontal: LotusTokens.space2,
                                              vertical: 2,
                                            ),
                                            decoration: BoxDecoration(
                                              color: LotusTokens.darkAccentBg,
                                              borderRadius:
                                                  BorderRadius.circular(
                                                LotusTokens.radiusPill,
                                              ),
                                            ),
                                            child: Text(
                                              '#${recipe.counter}',
                                              style: const TextStyle(
                                                color:
                                                    LotusTokens.darkAccentText,
                                                fontSize:
                                                    LotusTokens.fontSizeXs,
                                                fontWeight: FontWeight.w600,
                                              ),
                                            ),
                                          ),
                                        ],
                                      ),
                                      if (recipe.username.isNotEmpty) ...[
                                        const SizedBox(height: 2),
                                        Text(
                                          recipe.username,
                                          style: const TextStyle(
                                            color: LotusTokens.darkInkMuted,
                                            fontSize: LotusTokens.fontSizeSm,
                                          ),
                                        ),
                                      ],
                                      const SizedBox(
                                        height: LotusTokens.space3,
                                      ),
                                      Container(
                                        width: double.infinity,
                                        padding: const EdgeInsets.symmetric(
                                          horizontal: LotusTokens.space3,
                                          vertical: LotusTokens.space2,
                                        ),
                                        decoration: BoxDecoration(
                                          color: LotusTokens.darkSurfaceSubtle,
                                          borderRadius: BorderRadius.circular(
                                            LotusTokens.radiusMd,
                                          ),
                                        ),
                                        child: Text(
                                          revealed
                                              ? derived
                                              : '•' * derived.length,
                                          style: const TextStyle(
                                            fontFamily: 'monospace',
                                            color: LotusTokens.darkInkPrimary,
                                            fontSize: LotusTokens.fontSizeSm,
                                          ),
                                        ),
                                      ),
                                      const SizedBox(
                                        height: LotusTokens.space2,
                                      ),
                                      Row(
                                        children: [
                                          TextButton.icon(
                                            onPressed: () {
                                              setState(() {
                                                if (revealed) {
                                                  _revealedIndices.remove(
                                                    item.idx,
                                                  );
                                                } else {
                                                  _revealedIndices.add(
                                                    item.idx,
                                                  );
                                                }
                                              });
                                            },
                                            icon: Icon(
                                              revealed
                                                  ? Icons.visibility_off
                                                  : Icons.visibility,
                                              size: 18,
                                            ),
                                            label: Text(
                                              revealed ? 'Hide' : 'Show',
                                            ),
                                          ),
                                          TextButton.icon(
                                            onPressed: () {
                                              Clipboard.setData(
                                                ClipboardData(text: derived),
                                              );
                                              ScaffoldMessenger.of(context)
                                                  .showSnackBar(
                                                const SnackBar(
                                                  content: Text(
                                                    'Password copied to clipboard',
                                                  ),
                                                  duration: Duration(
                                                    seconds: 2,
                                                  ),
                                                ),
                                              );
                                            },
                                            icon: const Icon(
                                              Icons.copy,
                                              size: 18,
                                            ),
                                            label: const Text('Copy'),
                                          ),
                                          const Spacer(),
                                          TextButton.icon(
                                            onPressed: () async {
                                              final next =
                                                  List<PasswordRecipe>.from(
                                                _recipes,
                                              );
                                              next[item.idx] =
                                                  recipe.rotateCounter();
                                              await _persistRecipes(next);
                                            },
                                            icon: const Icon(
                                              Icons.refresh,
                                              size: 18,
                                            ),
                                            label: const Text('Rotate (+1)'),
                                          ),
                                        ],
                                      ),
                                    ],
                                  ),
                                );
                              },
                            ),
                    ),
                  ],
                ),
    );
  }
}
