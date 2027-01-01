# Vase 2.8.9

## What's new since 2.8.7

Version 2.8.8 was published without a Mac app, and its desktop files carried the number 2.8.7. This release replaces it.

### New

- **Security settings in one place.** Auto-lock (5, 15 or 30 minutes), passkey unlock and the wallet password are now under More → Account & Security.
- **Your receiving address is linked to your Lotus account** when you sign in, so rewards and payouts can reach you without copying it. An address you linked before is kept until you choose a new default receive wallet.

### Fixed

- **Payment links no longer freeze the wallet.** Opening Generate Payment Link could lock up the page while it searched for earlier links.
- **Signing in to the browser extension works** when wallet.lotus.net already has a wallet open. It could fail with "Could not unlock this wallet envelope".
- **Encrypted account backups follow your passkeys.** Adding or removing a passkey now updates the backup as well, not only this device.
- **Games with a stake work with the browser extension**, such as chess and checkers.
- **Declining a payment says so.** The site was told that you had declined to sign in.
- **A click on Pay is never ignored.** The button shows when it isn't ready yet, and works as soon as it is.
- **Wallet errors when unlocking are in plain English.**
- **The web wallet recovers from an update.** A page that was opened during an update could stay on "Opening Vase…". It now reloads itself once, or offers a button.

These changes are in the web wallet, the desktop apps and the browser extension. The phone app only gets the new version number.
