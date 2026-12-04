import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Progress, SearchFilter, Select } from '@dcaldeira/design-system';
import { ConversationDrawer } from './components/ConversationDrawer.jsx';
import { ArrowUpRight, Mark } from './components/Icons.jsx';
import { ReleaseDate, ReleaseHub } from './components/ReleaseHub.jsx';
import { api } from './lib/api.js';
import { portugueseDate } from './lib/topics.js';
import { usePolling, useReview } from './hooks.js';

// Every app gets its own colour; the whole page re-tints when you switch.
const ACCENTS = ['#c8ff3d', '#ff7a59', '#4cc9ff', '#ff5fa2', '#ffc233', '#3dffb0', '#b794ff'];

const CACHE_KEY = 'release-hub-snapshot';
const readCached = () => {
  try {
    const data = JSON.parse(sessionStorage.getItem(CACHE_KEY));
    return data?.schemaVersion === 1 && Array.isArray(data.apps) ? data : null;
  } catch {
    return null;
  }
};
const writeCached = (data) => {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    // Storage can be full or blocked; the cache is only a speed-up.
  }
};

const githubUrl = (url) =>
  typeof url === 'string' && url.startsWith('https://github.com/') ? url : undefined;

/** Counts up to `value` once it changes, unless the visitor prefers reduced motion. */
function useCountUp(value) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (
      typeof value !== 'number' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      setShown(value);
      from.current = value;
      return undefined;
    }
    const start = typeof from.current === 'number' ? from.current : 0;
    const t0 = performance.now();
    let frame;
    const tick = (now) => {
      const t = Math.min(1, (now - t0) / 900);
      const eased = 1 - Math.pow(1 - t, 4);
      setShown(Math.round(start + (value - start) * eased));
      if (t < 1) frame = requestAnimationFrame(tick);
      else from.current = value;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return shown;
}

const UNKNOWN = { version: null, status: 'unknown' };

/** A shared package version (tooling or design system), marked against the latest one. */
function PackageValue({ info = UNKNOWN, latest }) {
  const labels = {
    'not-adopted': 'Não utilizado',
    unresolved: 'Por resolver',
    unknown: 'Indisponível',
  };
  const freshness =
    info.status === 'source' || !info.version || !latest
      ? null
      : info.version === latest
        ? 'current'
        : 'behind';
  return (
    <div className="package-value">
      <span className={`value${info.version ? ' mono' : ' is-empty'}`}>
        {info.version ?? labels[info.status] ?? 'Indisponível'}
      </span>
      {freshness ? (
        <span className={`freshness is-${freshness}`}>
          {freshness === 'current' ? 'Atual' : 'Desatualizado'}
        </span>
      ) : null}
      {info.revision ? <small className="detail mono">{info.revision.slice(0, 7)}</small> : null}
    </div>
  );
}

function Skeleton({ className = '' }) {
  return <span className={`skeleton ${className}`} aria-hidden="true" />;
}

function HomeSkeleton() {
  return (
    <div className="portfolio" role="status" aria-busy="true">
      <span className="visually-hidden">A carregar as versões…</span>
      <div className="portfolio-body">
        <div className="stats">
          {[0, 1, 2, 3].map((key) => (
            <div key={key} className="stat-block">
              <Skeleton className="skeleton-number" />
              <Skeleton className="skeleton-text" />
            </div>
          ))}
        </div>
        <Skeleton className="skeleton-heading" />
        <div className="ledger">
          {[0, 1, 2, 3, 4, 5].map((key) => (
            <div key={key} className="app-card is-skeleton">
              <Skeleton className="skeleton-text" />
              <Skeleton className="skeleton-text" />
              <Skeleton className="skeleton-text" />
              <Skeleton className="skeleton-text" />
              <Skeleton className="skeleton-text" />
              <span />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Ticker({ apps }) {
  const recent = apps
    .filter((app) => app.version && app.releasedAt)
    .sort((a, b) => Date.parse(b.releasedAt) - Date.parse(a.releasedAt));
  if (!recent.length) return null;
  const row = (hidden) => (
    <ul className="ticker-row" aria-hidden={hidden || undefined}>
      {recent.map((app) => (
        <li key={app.repository}>
          <span className="ticker-emoji">{app.emoji ?? '📦'}</span>
          <strong>{app.name}</strong>
          <span className="mono">{app.version}</span>
          <ReleaseDate value={app.releasedAt} />
        </li>
      ))}
    </ul>
  );
  return (
    <div className="ticker" role="group" aria-label="Publicações recentes">
      <div className="ticker-track">
        {row(false)}
        {row(true)}
      </div>
    </div>
  );
}

function AppTabs({ apps, selected, onSelect }) {
  const nav = useRef(null);
  // Keep the chosen app visible in the scrolling strip (matters on phones).
  useEffect(() => {
    const tab = nav.current?.querySelector('[aria-pressed="true"]');
    if (!tab || !nav.current) return;
    const strip = nav.current;
    strip.scrollTo({
      left: tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2,
      behavior: 'smooth',
    });
  }, [selected]);
  return (
    <nav ref={nav} id="app-nav" className="app-tabs" aria-label="Escolher uma aplicação">
      <button
        type="button"
        className="app-choice"
        style={{ '--tab': ACCENTS[0] }}
        aria-pressed={selected === ''}
        onClick={() => onSelect('')}
      >
        <span className="choice-emoji" aria-hidden="true">
          🏠
        </span>
        <span className="choice-name">Início</span>
      </button>
      {apps.map((app, index) => (
        <button
          key={app.repository}
          type="button"
          className="app-choice"
          style={{ '--tab': ACCENTS[index % ACCENTS.length] }}
          aria-pressed={app.repository === selected}
          onClick={() => onSelect(app.repository)}
        >
          <span className="choice-emoji" aria-hidden="true">
            {app.emoji ?? '📦'}
          </span>
          <span className="choice-name">{app.name}</span>
          <span className="choice-version mono">{app.version ?? '—'}</span>
        </button>
      ))}
    </nav>
  );
}

function Bento({ app, review }) {
  const repository = app?.repository;
  const loaded = review.isLoaded(repository);
  const waiting = !loaded && !review.hasError(repository);
  let total = 0;
  let validated = 0;
  let open = 0;
  for (const release of app?.releases ?? []) {
    const context = (item) => ({
      repository,
      version: release.version,
      item: item.id,
      text: item.text,
    });
    for (const item of release.items ?? []) {
      total++;
      if (review.stateOf(context(item)).validated) validated++;
    }
    for (const item of [
      ...(release.items ?? []),
      ...(release.technicalItems ?? []),
      { id: 'release', text: '' },
    ]) {
      const state = review.stateOf(context(item));
      if (state.count && !state.closed) open++;
    }
  }
  const caption = loaded
    ? `${validated} de ${total} novidades validadas`
    : review.hasError(repository)
      ? 'Revisão indisponível de momento'
      : 'A carregar a revisão…';
  const percent = loaded && total ? Math.round((validated / total) * 100) : null;
  const pShown = useCountUp(percent);
  const tShown = useCountUp(total);
  const pendingShown = useCountUp(loaded ? total - validated : null);
  const openShown = useCountUp(loaded ? open : null);
  return (
    <section className="bento" aria-label="Aplicação selecionada">
      <div className="tile tile-name">
        <div className="selected-app-heading">
          <span className="selected-emoji" aria-hidden="true">
            {app?.emoji ?? '📦'}
          </span>
          <span className="selected-label">A acontecer em</span>
        </div>
        <div className="selected-name">
          <h2>{app?.name}</h2>
        </div>
        {githubUrl(app?.repositoryUrl) ? (
          <a className="tile-link" href={app.repositoryUrl}>
            Ver no GitHub <ArrowUpRight />
          </a>
        ) : null}
      </div>
      <div className="tile tile-score review-overview" aria-label="Estado de revisão">
        <span className="review-percent" aria-hidden="true">
          {waiting ? <Skeleton className="skeleton-number" /> : (pShown ?? '—')}
          {percent === null ? null : <small>%</small>}
        </span>
        <span className="review-score-label">validado</span>
      </div>
      <div className="tile tile-stats">
        <div className="review-stats">
          <div className="stat">
            <span className="stat-label">Novidades</span>
            <strong className="stat-value">{tShown}</strong>
          </div>
          <div className="stat">
            <span className="stat-label">Por validar</span>
            <strong className="stat-value">
              {waiting ? <Skeleton className="skeleton-stat" /> : (pendingShown ?? '—')}
            </strong>
          </div>
          <div className="stat">
            <span className="stat-label">Conversas em aberto</span>
            <strong className="stat-value">
              {waiting ? <Skeleton className="skeleton-stat" /> : (openShown ?? '—')}
            </strong>
          </div>
        </div>
        <div className="review-completion">
          <span className="progress-caption">{caption}</span>
          <Progress
            variant="primary"
            size="md"
            value={validated}
            max={total || 1}
            label={caption}
          />
        </div>
      </div>
    </section>
  );
}

/** How many apps install `latest`, out of those whose version is known (the package's own repo excluded). */
function adoption(apps, key, latest) {
  const users = apps.filter((app) => app[key]?.version && app[key].status !== 'source');
  return {
    current: users.filter((app) => app[key].version === latest).length,
    total: users.length,
  };
}

function Home({ apps, latestTooling, onSelect }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('latest');
  const released = apps.filter((app) => app.version).length;
  const unreleased = apps.filter((app) => app.status === 'unreleased').length;
  // The design system's own repository reports the latest version it publishes.
  const latestDesignSystem =
    apps.find((app) => app.designSystem?.status === 'source')?.designSystem.version ?? null;
  const tooling = adoption(apps, 'tooling', latestTooling);
  const designSystem = adoption(apps, 'designSystem', latestDesignSystem);
  const visible = useMemo(() => {
    const term = query.toLocaleLowerCase('pt-PT').trim();
    return apps
      .filter(
        (app) =>
          `${app.name} ${app.repository}`.toLocaleLowerCase('pt-PT').includes(term) &&
          (filter === 'all' ||
            (filter === 'released' ? Boolean(app.version) : app.status === 'unreleased')),
      )
      .sort(
        sort === 'name'
          ? (a, b) => a.name.localeCompare(b.name, 'pt-PT')
          : (a, b) => (Date.parse(b.releasedAt) || 0) - (Date.parse(a.releasedAt) || 0),
      );
  }, [apps, query, filter, sort]);
  const latestRelease = apps
    .filter((app) => app.version && app.releasedAt)
    .sort((a, b) => Date.parse(b.releasedAt) - Date.parse(a.releasedAt))[0];
  const filters = [
    ['all', 'Todas', apps.length],
    ['released', 'Publicadas', released],
    ['unreleased', 'Por publicar', unreleased],
  ];
  const upToDate = ({ current, total }) =>
    total ? `${current} de ${total} aplicações atualizadas` : 'Nenhuma aplicação identificada';
  return (
    <div id="apps" className="portfolio">
      <h2 className="visually-hidden">Resumo das aplicações</h2>
      <div className="portfolio-body">
        <div className="stats" aria-label="Resumo das aplicações">
          <div className="stat-block">
            <span className="stat-kicker">Aplicações</span>
            <strong>{apps.length}</strong>
            <span>{`${released} com versões publicadas`}</span>
          </div>
          <div className="stat-block">
            <span className="stat-kicker">Tooling mais recente</span>
            <strong className="mono">{latestTooling ?? '—'}</strong>
            <span>{latestTooling ? upToDate(tooling) : 'Versão indisponível'}</span>
          </div>
          <div className="stat-block">
            <span className="stat-kicker">Design system mais recente</span>
            <strong className="mono">{latestDesignSystem ?? '—'}</strong>
            <span>{latestDesignSystem ? upToDate(designSystem) : 'Versão indisponível'}</span>
          </div>
          <div className="stat-block">
            <span className="stat-kicker">Última publicação</span>
            <strong className="stat-app">
              {latestRelease ? `${latestRelease.emoji ?? '📦'} ${latestRelease.name}` : '—'}
            </strong>
            {latestRelease ? (
              <span>
                <span className="mono">{latestRelease.version}</span> ·{' '}
                <ReleaseDate value={latestRelease.releasedAt} />
              </span>
            ) : (
              <span>Ainda não há versões publicadas</span>
            )}
          </div>
        </div>
        <div className="section-heading">
          <h2>
            Todas as aplicações <span className="count">{apps.length}</span>
          </h2>
        </div>
        <div className="collection-controls">
          <div className="filters" role="group" aria-label="Filtrar aplicações">
            {filters.map(([id, label, count]) => (
              <Button
                key={id}
                variant={filter === id ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
              >
                {`${label} ${count}`}
              </Button>
            ))}
          </div>
          <div className="controls-end">
            <SearchFilter
              id="search"
              label="Pesquisar aplicações"
              placeholder="Pesquisar aplicações…"
              value={query}
              onChange={setQuery}
            />
            <div className="sort">
              <Select
                id="sort"
                label="Ordenar aplicações"
                value={sort}
                onChange={setSort}
                options={[
                  { value: 'latest', label: 'Publicação mais recente' },
                  { value: 'name', label: 'Nome A–Z' },
                ]}
              />
            </div>
          </div>
        </div>
        <p role="status" aria-live="polite" className="portfolio-message">
          {!visible.length
            ? 'Nenhuma aplicação corresponde aos filtros.'
            : apps.some((app) => app.status === 'unavailable')
              ? 'Algumas aplicações estão indisponíveis. Verifique o acesso aos repositórios.'
              : ''}
        </p>
        <div className="ledger">
          <div className="ledger-head" aria-hidden="true">
            <span>Aplicação</span>
            <span>Versão</span>
            <span>Tooling</span>
            <span>Design system</span>
            <span>Publicação</span>
            <span />
          </div>
          {visible.map((app) => (
            <article key={app.repository} className="app-card">
              <div className="identity">
                <span className="app-icon">{app.emoji ?? '📦'}</span>
                <h3>
                  <button
                    type="button"
                    className="app-card-button"
                    onClick={() => onSelect(app.repository)}
                  >
                    {app.name}
                  </button>
                </h3>
              </div>
              <p className={`app-version${app.version ? ' mono' : ' is-empty'}`}>
                {app.version ?? 'Sem versão publicada'}
              </p>
              <dl className="card-metrics">
                <div>
                  <dt>Tooling</dt>
                  <dd>
                    <PackageValue info={app.tooling} latest={latestTooling} />
                  </dd>
                </div>
                <div>
                  <dt>Design system</dt>
                  <dd>
                    <PackageValue info={app.designSystem} latest={latestDesignSystem} />
                  </dd>
                </div>
                <div>
                  <dt>Publicação</dt>
                  <dd>
                    <ReleaseDate value={app.releasedAt} />
                  </dd>
                </div>
              </dl>
              {githubUrl(app.repositoryUrl) ? (
                <a
                  className="app-card-github"
                  href={app.repositoryUrl}
                  aria-label={`${app.name} no GitHub`}
                >
                  GitHub <ArrowUpRight />
                </a>
              ) : (
                <span />
              )}
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}

export function App() {
  const [snapshot, setSnapshot] = useState(readCached);
  const [failed, setFailed] = useState(false);
  // '' is the home page; an app's own screen is chosen by `?app=`.
  const [selected, setSelected] = useState(() => {
    const wanted = new URLSearchParams(location.search).get('app');
    return readCached()?.apps.some((entry) => entry.repository === wanted) ? wanted : '';
  });
  const [conversation, setConversation] = useState(null);
  const review = useReview();
  const drafts = useRef(new Map());

  useEffect(() => {
    let cancelled = false;
    let loading = false;
    let initialized = false;
    const controller = new AbortController();
    const refresh = async () => {
      if (loading || cancelled) return;
      loading = true;
      try {
        const response = await fetch('/api/releases', {
          cache: 'no-cache',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (data.schemaVersion !== 1 || !Array.isArray(data.apps)) throw new Error();
        if (cancelled) return;
        const params = new URLSearchParams(location.search);
        const apps = data.apps;
        setSnapshot(data);
        writeCached(data);
        setFailed(false);
        setSelected((current) =>
          apps.some((app) => app.repository === current)
            ? current
            : (apps.find((app) => app.repository === params.get('app'))?.repository ?? ''),
        );
        if (initialized) return;
        initialized = true;
        // A shared link opens the conversation it points at.
        const app = apps.find((entry) => entry.repository === params.get('app'));
        const release = app?.releases.find((entry) => entry.version === params.get('release'));
        const item = params.get('item');
        let entry = [...(release?.items ?? []), ...(release?.technicalItems ?? [])].find(
          (candidate) => candidate.id === item,
        );
        if (!entry && release && item?.startsWith('reported-')) {
          const shared = await api({ repository: app.repository, view: 'summary' });
          if (cancelled) return;
          entry = shared.reportedItems?.[release.version]?.find(
            (candidate) => candidate.id === item,
          );
        }
        if (release && (item === 'release' || entry))
          setConversation({
            repository: app.repository,
            version: release.version,
            item,
            appName: app.name,
            text: entry?.text ?? 'Conversa sobre esta versão e novas descobertas',
            technical: Boolean(entry?.id?.startsWith('technical-')),
            reported: Boolean(entry?.reported),
          });
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        loading = false;
      }
    };
    const whenVisible = () => {
      if (!document.hidden) refresh();
    };
    refresh();
    const interval = setInterval(whenVisible, 30_000);
    document.addEventListener('visibilitychange', whenVisible);
    window.addEventListener('focus', whenVisible);
    return () => {
      cancelled = true;
      controller.abort();
      clearInterval(interval);
      document.removeEventListener('visibilitychange', whenVisible);
      window.removeEventListener('focus', whenVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loaded = snapshot !== null;
  useEffect(() => {
    // Switching back to an app reuses its review summary while it is fresh.
    if (selected) review.refresh(selected, { maxAge: 15_000 });
    else if (loaded) {
      const url = new URL(location.href);
      for (const key of [...url.searchParams.keys()]) url.searchParams.delete(key);
      url.hash = '';
      history.replaceState(null, '', url);
    }
  }, [selected, loaded, review.refresh]);

  usePolling(() => review.refresh(selected), 30_000, Boolean(selected));

  const apps = snapshot?.apps ?? [];
  const chooseApp = (repository) => {
    setSelected(repository);
    requestAnimationFrame(() =>
      document
        .getElementById('release-notes')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    );
  };
  const app = apps.find((entry) => entry.repository === selected);
  const updated = failed
    ? 'Informação indisponível'
    : snapshot
      ? portugueseDate(snapshot.generatedAt) +
        (Date.now() - Date.parse(snapshot.generatedAt) > 120000 ? ' · Atualização em atraso' : '')
      : 'A carregar as versões…';

  const stale = Boolean(snapshot) && Date.now() - Date.parse(snapshot.generatedAt) > 120000;
  const accentIndex = Math.max(
    0,
    apps.findIndex((entry) => entry.repository === selected),
  );
  const home = !app;
  useEffect(() => {
    document.documentElement.style.setProperty('--accent', ACCENTS[accentIndex % ACCENTS.length]);
  }, [accentIndex]);
  return (
    <>
      <a className="skip" href={home ? '#apps' : '#release-notes'}>
        {home ? 'Saltar para as aplicações' : 'Saltar para as novidades'}
      </a>
      <header className="site-header">
        <div className="header-content">
          <a href="./" className="brand">
            <Mark />
            <span className="brand-name">tooling</span>
          </a>
          <div className="header-end">
            <span className={`header-status${stale || failed ? ' is-stale' : ''}`}>
              <i className="live-dot" aria-hidden="true" />
              {failed ? 'Sem ligação' : stale ? 'Em atraso' : snapshot ? 'Em direto' : 'A ligar…'}
            </span>
            {snapshot?.latestTooling ? (
              <span className="header-version" title="Versão mais recente do tooling">
                tooling <span className="mono">{snapshot.latestTooling}</span>
              </span>
            ) : null}
            <a className="header-link" href="https://github.com/DuarteCaldeira/tooling">
              GitHub <ArrowUpRight />
            </a>
          </div>
        </div>
      </header>
      {snapshot ? (
        <AppTabs apps={apps} selected={selected} onSelect={setSelected} />
      ) : failed ? null : (
        <div className="app-tabs" aria-hidden="true">
          {[0, 1, 2, 3, 4, 5].map((key) => (
            <Skeleton key={key} className="skeleton-tab" />
          ))}
        </div>
      )}
      <main className="workspace">
        <div className="main-area">
          <h1 className="visually-hidden">{home ? 'Visão geral' : 'Novidades'}</h1>
          {failed ? (
            <p role="status" id="release-refresh-error">
              Não foi possível carregar as versões. Tente novamente dentro de instantes.
            </p>
          ) : null}
          {!snapshot && !failed ? (
            <HomeSkeleton />
          ) : snapshot ? (
            <>
              {home ? (
                <>
                  <Ticker apps={apps} />
                  <Home
                    apps={apps}
                    latestTooling={snapshot.latestTooling ?? null}
                    onSelect={chooseApp}
                  />
                </>
              ) : (
                <>
                  <Bento app={app} review={review} />
                  <ReleaseHub apps={apps} app={app} review={review} onOpen={setConversation} />
                </>
              )}
            </>
          ) : null}
          <footer>
            <span>Atualizado: {updated}</span>
            <span>
              Hora de Portugal continental <span aria-hidden="true">·</span>{' '}
              <a href="/api/releases">Dados das versões</a>
            </span>
          </footer>
        </div>
      </main>
      <ConversationDrawer
        context={conversation}
        onClose={() => setConversation(null)}
        review={review}
        onReported={(item) =>
          setConversation({
            repository: item.repository,
            version: item.version,
            item: item.id,
            text: item.text,
            appName: conversation.appName,
            reported: true,
          })
        }
        drafts={drafts}
      />
    </>
  );
}
