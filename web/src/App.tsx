import { useEffect, useState } from 'react';
import { History, Mic, Upload } from 'lucide-react';
import { api, type AppConfig } from './api';
import { Dashboard } from './components/Dashboard';
import { LiveTranscriber } from './components/LiveTranscriber';
import { TranscriptionDetail } from './components/TranscriptionDetail';
import { UploadPage } from './components/UploadPage';
import { engineName, setLanguageNames } from './format';

type Route = { name: 'record' } | { name: 'upload' } | { name: 'history' } | { name: 'detail'; id: number };

function readRoute(): Route {
  const detail = /^#\/t\/(\d+)$/.exec(location.hash);
  if (detail) return { name: 'detail', id: Number(detail[1]) };
  if (location.hash === '#/upload') return { name: 'upload' };
  return location.hash === '#/history' ? { name: 'history' } : { name: 'record' };
}

/** Tiny hash router: keeps the page on refresh and works on any static host. */
function useRoute(): Route {
  const [route, setRoute] = useState<Route>(readRoute);
  useEffect(() => {
    const onHash = () => setRoute(readRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return route;
}

const NAV: { section: 'record' | 'upload' | 'history'; href: string; label: string; Icon: typeof Mic }[] = [
  { section: 'record', href: '#/', label: 'Record', Icon: Mic },
  { section: 'upload', href: '#/upload', label: 'Upload', Icon: Upload },
  { section: 'history', href: '#/history', label: 'History', Icon: History },
];

export function App() {
  const route = useRoute();
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [configError, setConfigError] = useState('');
  // Bumped after each saved recording so History refetches when opened.
  const [savedCount, setSavedCount] = useState(0);

  useEffect(() => {
    api.config().then(
      (cfg) => {
        setLanguageNames(cfg.languages);
        setConfig(cfg);
      },
      (err: Error) => setConfigError(err.message),
    );
  }, []);

  // A transcription's page belongs to History in the navigation.
  const section = route.name === 'detail' ? 'history' : route.name;

  useEffect(() => {
    const titles = { record: 'Record', upload: 'Upload', history: 'History' } as const;
    if (route.name !== 'detail') document.title = `${titles[route.name]} · Vaani`;
  }, [route]);

  const nav = (
    <ul className="nav-list">
      {NAV.map(({ section: s, href, label, Icon }) => (
        <li key={s}>
          <a href={href} className="nav-item" aria-current={section === s ? 'page' : undefined}>
            <Icon size={18} strokeWidth={1.5} aria-hidden />
            <span>{label}</span>
          </a>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <aside className="sidebar">
        <div className="wordmark">
          <span className="wordmark-dot" aria-hidden />
          Vaani
        </div>
        <nav aria-label="Main">{nav}</nav>
        <div className="sidebar-foot">
          <span className="label">Engines</span>
          {config?.providers.length ? (
            <ul className="engine-list">
              {config.providers.map((p) => (
                <li key={p}>
                  <span className="status-dot is-on" aria-hidden />
                  {engineName(p)}
                </li>
              ))}
            </ul>
          ) : (
            <span className="muted">{config ? 'None configured' : 'Checking'}</span>
          )}
        </div>
      </aside>

      <header className="topbar">
        <div className="wordmark">
          <span className="wordmark-dot" aria-hidden />
          Vaani
        </div>
      </header>

      <main id="main" className="main" tabIndex={-1}>
        {configError && (
          <div className="notice is-error" role="alert">
            Cannot reach the server ({configError}). Check that the API is running, then reload the page.
          </div>
        )}
        {/* Record stays mounted so a recording in progress survives switching pages. */}
        <div hidden={route.name !== 'record'}>
          <LiveTranscriber config={config} active={route.name === 'record'} onSaved={() => setSavedCount((n) => n + 1)} />
        </div>
        {route.name === 'upload' && <UploadPage config={config} onSaved={() => setSavedCount((n) => n + 1)} />}
        {route.name === 'history' && <Dashboard key={savedCount} />}
        {route.name === 'detail' && <TranscriptionDetail key={route.id} id={route.id} config={config} />}
      </main>

      <nav className="tabbar" aria-label="Main">
        {nav}
      </nav>
    </div>
  );
}
