import { useState } from 'react';
import type { NotebookSummary } from '../types';
import { Droplet, OutboundArrow } from './Droplet';

const FEATURED: Array<{ slug: string; title: string; description: string; tags: string[] }> = [
  {
    slug: 'house-prices',
    title: 'house prices',
    description: 'linear regression on a tiny housing table. tweak lr and epochs, then run.',
    tags: ['regression', 'charts'],
  },
  {
    slug: 'services',
    title: 'services',
    description: 'typed services, layers, needs, and provide. blood effects without perform.',
    tags: ['services', 'stdlib'],
  },
  {
    slug: 'monte-carlo-pi',
    title: 'monte carlo pi',
    description: 'estimate pi with seeded random samples. drag the sample count and re-run.',
    tags: ['random', 'math'],
  },
  {
    slug: 'tour',
    title: 'tour',
    description: 'a short language tour: structs, match, failures, and stdout.',
    tags: ['intro', 'tour'],
  },
  {
    slug: 'csv-explorer',
    title: 'csv data explorer',
    description: 'read attached cities.csv, parse it in Blood, and chart rent against transit score.',
    tags: ['data', 'csv', 'files', 'charts'],
  },
];

export interface GalleryHeroProps {
  catalog: NotebookSummary[];
  onOpen: (slug: string, run?: boolean) => void;
  onNewBlank: () => void;
  onImport: (file: File) => void;
}

interface BenchRow {
  id: string;
  label: string;
  bloodLabel: string;
  bloodValue: number;
  bloodText: string;
  otherLabel: string;
  otherValue: number;
  otherText: string;
  ratio: string;
}

const BENCH_ROWS: BenchRow[] = [
  {
    id: 'idle-ram',
    label: 'Idle RAM (5 notebooks)',
    bloodLabel: 'Death Notes (blood-native)',
    bloodValue: 3.0,
    bloodText: '3.0 MB',
    otherLabel: 'JupyterLab + 5 kernels',
    otherValue: 387.6,
    otherText: '387.6 MB',
    ratio: '129× less',
  },
  {
    id: 'boot',
    label: 'Server Boot → Ready',
    bloodLabel: 'Death Notes (blood-native)',
    bloodValue: 13,
    bloodText: '13 ms',
    otherLabel: 'JupyterLab',
    otherValue: 2360,
    otherText: '2,360 ms',
    ratio: '181× faster',
  },
  {
    id: 'house-gd',
    label: 'House-Price GD (2k × 500)',
    bloodLabel: 'Blood 0.0.26',
    bloodValue: 3.73,
    bloodText: '3.73 ms',
    otherLabel: 'Python 3.14',
    otherValue: 310.5,
    otherText: '310.5 ms',
    ratio: '83× faster',
  },
  {
    id: 'monte-carlo',
    label: 'Monte Carlo π (5M darts)',
    bloodLabel: 'Blood 0.0.26',
    bloodValue: 17.2,
    bloodText: '17.2 ms',
    otherLabel: 'Python 3.14',
    otherValue: 5220,
    otherText: '5,220 ms',
    ratio: '304× faster',
  },
  {
    id: 'install',
    label: 'Install Size',
    bloodLabel: 'death-notes-server',
    bloodValue: 1.3,
    bloodText: '1.3 MB',
    otherLabel: 'JupyterLab venv',
    otherValue: 168,
    otherText: '168 MB',
    ratio: '129× smaller',
  },
];

function barWidth(value: number, max: number): string {
  if (max <= 0) return '0%';
  return `${Math.max((value / max) * 100, 1.2)}%`;
}

interface FilmSpec {
  id: 'trailer' | 'short';
  tab: string;
  title: string;
  meta: string;
  src: string;
  poster: string;
  aspect: '16x9' | '9x16';
  sourceUrl: string;
}

const FILMS: FilmSpec[] = [
  {
    id: 'trailer',
    tab: '16:9 launch trailer · 32s',
    title: 'death notes — launch trailer (1920×1080)',
    meta: 'written in blood with bloodshot · uncut live house-prices run + jupyter/python benchmarks · -14.4 LUFS',
    src: '/videos/death-notes-trailer-16x9.mp4',
    poster: '/videos/thumb-16x9.png',
    aspect: '16x9',
    sourceUrl: 'https://github.com/DavidSnoble/death-notes/blob/main/films/death_notes_trailer.blood',
  },
  {
    id: 'short',
    tab: '9:16 vertical short · 19s',
    title: 'death notes — vertical cut (1080×1920)',
    meta: 'native vertical bloodshot film · live mobile house-prices run + 129× RAM & 304× speed proof · -14.2 LUFS',
    src: '/videos/death-notes-short-9x16.mp4',
    poster: '/videos/thumb-9x16.png',
    aspect: '9x16',
    sourceUrl: 'https://github.com/DavidSnoble/death-notes/blob/main/films/death_notes_short.blood',
  },
];

export function GalleryHero({ catalog, onOpen, onNewBlank, onImport }: GalleryHeroProps) {
  const bySlug = new Map(catalog.map((nb) => [nb.slug, nb]));
  const [activeFilm, setActiveFilm] = useState<'trailer' | 'short'>('trailer');
  const film = FILMS.find((f) => f.id === activeFilm) ?? FILMS[0];

  return (
    <section className="dn-gallery">
      <div className="dn-hero-lockup">
        <Droplet />
        <span className="dn-wordmark">DEATH NOTES</span>
      </div>
      <p className="dn-lead">
        interactive notebooks for a <strong>stupidly fast</strong> language. real blood 0.0.26 compiled
        in a zero-root sandbox. no python.
      </p>
      <div className="dn-stamps">
        <span className="dn-stamp-pill">stupidly fast</span>
        <span className="dn-stamp-pill">blood 0.0.26</span>
        <span className="dn-stamp-pill">zero-root sandbox</span>
        <span className="dn-stamp-pill">no python</span>
      </div>
      <div className="dn-add-row dn-hero-actions">
        <button type="button" className="dn-stamp" onClick={() => onOpen('house-prices', true)}>
          open house-prices notebook
        </button>
        <button type="button" className="dn-box-btn" onClick={onNewBlank}>
          new blank
        </button>
        <label className="dn-box-btn">
          import .dnb.json
          <input
            type="file"
            accept=".dnb.json,.dnb,.deathnote.json,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImport(file);
              e.target.value = '';
            }}
          />
        </label>
      </div>
      <div className="dn-cards">
        {FEATURED.map((feat) => {
          const live = bySlug.get(feat.slug);
          return (
            <button
              key={feat.slug}
              type="button"
              className="dn-card"
              onClick={() => onOpen(feat.slug, true)}
            >
              <h2>{live?.title ?? feat.title}</h2>
              <p>{live?.description ?? feat.description}</p>
              <span className="dn-tags">
                {(live?.tags ?? feat.tags).map((tag) => (
                  <span className="dn-tag" key={tag}>
                    {tag}
                  </span>
                ))}
              </span>
              <span className="dn-card-meta">open & run</span>
            </button>
          );
        })}
      </div>
      <section className="dn-films" aria-labelledby="dn-films-title">
        <div className="dn-films-head">
          <div>
            <h2 id="dn-films-title" className="dn-bench-title">
              LAUNCH FILMS · RENDERED WITH BLOODSHOT
            </h2>
            <p className="dn-bench-lead">
              written in blood using anomaly&apos;s bloodshot studio. live notebook captures composited with real host benchmarks.
            </p>
          </div>
          <div className="dn-film-tabs" role="tablist" aria-label="Launch film format">
            {FILMS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={film.id === item.id}
                className={film.id === item.id ? 'dn-stamp' : 'dn-box-btn'}
                onClick={() => setActiveFilm(item.id)}
              >
                {item.tab}
              </button>
            ))}
          </div>
        </div>
        <div className="dn-film-well" data-aspect={film.aspect}>
          <video
            key={film.src}
            className="dn-film-video"
            controls
            playsInline
            preload="metadata"
            poster={film.poster}
            src={film.src}
          />
        </div>
        <div className="dn-film-foot">
          <span className="dn-film-meta">{film.meta}</span>
          <div className="dn-film-links">
            <a className="dn-box-btn" href={film.src} download>
              download .mp4
            </a>
            <a className="dn-box-btn" href={film.sourceUrl} target="_blank" rel="noreferrer">
              bloodshot source
              <OutboundArrow />
            </a>
          </div>
        </div>
      </section>
      <section className="dn-bench" aria-labelledby="dn-bench-title">
        <h2 id="dn-bench-title" className="dn-bench-title">
          MEASURED ON THIS HOST · BLOOD 0.0.26 VS JUPYTER / PYTHON
        </h2>
        <p className="dn-bench-lead">
          real medians from this machine. crimson is Blood / Death Notes; grey is JupyterLab or CPython.
        </p>
        <div className="dn-bench-list">
          {BENCH_ROWS.map((row) => {
            const max = Math.max(row.bloodValue, row.otherValue);
            return (
              <article className="dn-bench-row" key={row.id}>
                <header className="dn-bench-head">
                  <h3>{row.label}</h3>
                  <span className="dn-bench-ratio">{row.ratio}</span>
                </header>
                <div className="dn-bench-pair">
                  <div className="dn-bench-meta">
                    <span>{row.bloodLabel}</span>
                    <span className="dn-bench-num">{row.bloodText}</span>
                  </div>
                  <div className="dn-bench-track" aria-hidden="true">
                    <div className="dn-bench-fill dn-bench-fill-blood" style={{ width: barWidth(row.bloodValue, max) }} />
                  </div>
                </div>
                <div className="dn-bench-pair">
                  <div className="dn-bench-meta">
                    <span>{row.otherLabel}</span>
                    <span className="dn-bench-num">{row.otherText}</span>
                  </div>
                  <div className="dn-bench-track" aria-hidden="true">
                    <div className="dn-bench-fill dn-bench-fill-other" style={{ width: barWidth(row.otherValue, max) }} />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </section>
  );
}
