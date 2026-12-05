VAULTSPACE FOR WINDOWS

Double-click VaultSpace.exe. Your browser opens once the local server is ready.
No Node.js installation, terminal window, or internet connection is needed for
local files. External image/video links still need their original website.

Keep VaultSpace.exe, VaultSpace.ico, launcher.json, app, and runtime together.
You can move this application folder anywhere on D:.

DATA LOCATION
The default is D:\oiqbcnloaskbcjwhdjkmc\Project\VaultSpace\vaultspace-data.
Encrypted database and files live in its data
folder; the small mode config and runtime temporary directory live outside data.
The launcher refuses a data location outside D: and never falls back to C:.
An existing vault on C: is NOT copied, moved, reset, or deleted by this launcher.
On first launch this D: location will ask you to create a new local vault.

TRAY MENU
Find the VaultSpace icon in the Windows system tray (possibly under the ^ arrow).
Double-click it to open the app. Right-click for Open, Open data folder, or Quit
and lock vault. Closing the browser leaves the server running in the tray.
Double-clicking the exe again reopens the existing instance.
The in-app lock button and Ctrl+Shift+L still lock the vault immediately.

SETTINGS
Edit launcher.json while VaultSpace is stopped to change DataDirectory or Port.
Use an absolute D: path. The default local address is http://127.0.0.1:43127.
Use the same port to retain browser appearance preferences and bookmarks.
Changing DataDirectory opens a different vault; it does not migrate your data.
Cloud credentials and developer .env files are not bundled. The launcher defaults
to Local mode; this portable package does not configure a Neon/R2 account.

PHONE ACCESS ON YOUR HOME WI-FI
The app server stays on 127.0.0.1. A separate HTTPS gateway uses your private
network address and Port + 1 (normally 43128), restricted to the same subnet.
Open Settings > Security for your phone address and certificate setup instructions.
Transfer the public certificate to your phone, verify its SHA-256 fingerprint,
and install/trust it before entering your master password. Do not bypass warnings.
On iPhone, also enable full trust in General > About > Certificate Trust Settings.
Run Enable-PhoneAccess.ps1 from this folder in Administrator PowerShell once.
Mark your trusted home Wi-Fi Private in Windows Settings; the firewall rule does
not open Public networks. No port forwarding or cloud service is required.
Keep the laptop awake and running. Sign out ends only this device's session;
Lock all devices clears the keyring and disconnects every device.
PhoneAccess: false in launcher.json disables the gateway. PhoneAddress can select
a specific private IPv4 interface. Restart after the laptop's Wi-Fi address changes.
Transport certificates/keys are under the data root's runtime/tls directory,
outside the encrypted vault data. Never share the private JSON key files.

UPDATING AND BACKUPS
Quit from the tray before replacing the app folder. Keep your vaultspace-data folder.
Back up the complete data directory with the app stopped and keep your master
password safe. Losing that password means the encrypted vault cannot be unlocked.

BUILD FROM SOURCE
On Windows x64 with Node.js 24 and .NET Framework compiler installed:
  npm ci
  npm run build:windows
  npm run test:windows
Output: dist\windows\VaultSpace\VaultSpace.exe
The package includes a Node runtime; end users do not need the build tools.
The executable is unsigned. It has not been submitted for Windows code signing.
Windows application-control policies may require a trusted signature or explicit
administrator approval before this executable can run. A successful build alone
does not override those policies. To test only the packaged server on such a
device, run npm run test:windows -- --server-only; that does not test the exe UI.

AUTOMATION
  VaultSpace.exe --quit
  VaultSpace.exe --smoke-test --data-dir D:\some-empty-test-folder --port 43128
The smoke test starts and stops the server without opening a browser or tray UI.

