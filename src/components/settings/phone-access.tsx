'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client';

export function PhoneAccess() {
  const { data } = useQuery({
    queryKey: ['phone-access'],
    queryFn: () =>
      api<{ mobileUrl: string | null; certificateFingerprint: string | null }>(
        '/api/vault',
      ),
  });
  return (
    <section className="card settings-section">
      <h2>Phone access on your Wi-Fi</h2>
      {data?.mobileUrl ? (
        <>
          <p>
            Keep this laptop awake with VaultSpace running. Connect your phone
            to the same Wi-Fi, then open:
          </p>
          <p>
            On Windows, mark your trusted home Wi-Fi as Private and run
            Enable-PhoneAccess.ps1 from the app folder in an Administrator
            PowerShell once.
          </p>
          <p style={{ overflowWrap: 'anywhere' }}>
            <a href={data.mobileUrl}>{data.mobileUrl}</a>
          </p>
          <p>
            Before signing in, install this laptop’s certificate on your phone.
            Transfer only the downloaded certificate using USB or a trusted
            method.
          </p>
          <a
            className="btn"
            href="/api/vault?certificate=1"
            download="VaultSpace-Phone-CA.cer"
          >
            Download phone certificate on laptop
          </a>
          <p>
            Android: Settings → Security → Encryption &amp; credentials →
            Install a certificate → CA certificate. Names vary by phone.
          </p>
          <p>
            iPhone: open the certificate, install its profile in Settings, then
            enable it under General → About → Certificate Trust Settings.
          </p>
          <p>Verify the SHA-256 certificate fingerprint before trusting it:</p>
          <p style={{ overflowWrap: 'anywhere', fontFamily: 'monospace' }}>
            {data.certificateFingerprint}
          </p>
          <p>
            Sign in with your master password after the browser trusts the
            connection. Sign out ends only this device’s session. Lock all
            devices closes the vault everywhere.
          </p>
        </>
      ) : (
        <p>
          Start the Windows launcher or run <code>npm run start:local</code>{' '}
          after building to enable secure phone access. The laptop needs a
          private Wi-Fi address.
        </p>
      )}
    </section>
  );
}
