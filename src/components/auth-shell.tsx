import type { ReactNode } from 'react';
import { Layers3, LockKeyhole, ShieldCheck } from 'lucide-react';

export function AuthShell({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <main className="login">
      <section className="login-intro">
        <div className="brand" style={{ padding: 0 }}>
          <Layers3 color="#60a5fa" /> VAULTSPACE
        </div>
        <div>
          <div
            className="badge"
            style={{
              background: '#203354',
              color: '#a9c9ff',
              marginBottom: 27,
            }}
          >
            <ShieldCheck size={13} /> YOUR PRIVATE SPACE
          </div>
          <h1>
            Everything worth keeping.
            <br />
            <span style={{ color: '#83adf9' }}>One private space.</span>
          </h1>
          <p>
            Your documents, your memories, your ideas. Securely stored,
            thoughtfully organized, and always within reach.
          </p>
        </div>
        <span
          style={{
            color: '#94a3b8',
            fontSize: 'max(9px, calc(13.5px * var(--vault-font-scale, 1)))',
          }}
        >
          Private by design. Yours by default.
        </span>
      </section>
      <section className="login-form">
        <div>
          <LockKeyhole className="login-mark" size={26} />
          <h1 className="login-heading">{title}</h1>
          <p className="muted login-description">{description}</p>
          {children}
          <p className="muted login-security">
            <ShieldCheck
              size={12}
              style={{
                display: 'inline',
                verticalAlign: 'middle',
                marginRight: 5,
              }}
            />{' '}
            Private access · Single owner · Secure sessions
          </p>
        </div>
      </section>
    </main>
  );
}
