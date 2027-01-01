# Vase 2.8.9

## What's new since 2.8.7

Version 2.8.8 was published without a Mac app, and its desktop files carried the number 2.8.7. This release replaces it.

A change is in the web wallet, the desktop apps and the browser extension unless its line names an app. The phone app only gets the new version number.

### New

- **Web wallet and desktop apps: security settings in one place.** Auto-lock (5, 15 or 30 minutes), passkey unlock and the wallet password are now under More → Account & Security.
- **Web wallet: your receiving address is linked to your Lotus account** when you sign in, so rewards and payouts can reach you without copying it. An address you linked before is kept until you choose a new default receive wallet.

### Fixed

- **Payment links no longer freeze the wallet.** Opening Generate Payment Link could lock it up while it searched for earlier links.
- **Declining a payment says so.** The site was told that you had declined to sign in.
- **A click on Pay is never ignored.** The button shows when it isn't ready yet, and works as soon as it is.
- **Web wallet: account backups follow your passkeys.** Adding or removing a passkey now updates the encrypted backup as well, not only this device.
- **Web wallet: a page recovers from an update.** If it was opened during an update, it could stay on "Opening Vase…". It now reloads itself once, or offers a button.
- **Browser extension: signing in works** when wallet.lotus.net already has a wallet open. It could fail with "Could not unlock this wallet envelope".
- **Browser extension: games with a stake work**, such as chess and checkers.
- **Web wallet and browser extension: errors when unlocking your account's wallet are in plain English.**
