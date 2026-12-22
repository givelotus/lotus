// Vase shows an entropy readout ("~48 bits") beside a neutral tier label instead of
// qualitative verdicts like "Weak" or "Strong": a short heuristic must not tell users
// their password is good. These feed @givelotus/ui UiPasswordStrength.
export const PASSWORD_STRENGTH_PROPS = Object.freeze({
  minLength: 12,
  showEntropy: true,
  weakLabel: 'Low entropy',
  fairLabel: 'Moderate entropy',
  goodLabel: 'High entropy',
  strongLabel: 'Very high entropy',
});
