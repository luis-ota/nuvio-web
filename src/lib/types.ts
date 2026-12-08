/* Core Stremio-addon-protocol types used across the app.
   The app holds no content: everything comes from user-installed addons
   (or the built-in clearly-labeled demo catalog). */

export type MediaType = 'movie' | 'series' | string;

export interface ManifestCatalog {
  type: string;
  id: string;
  name?: string;
  extra?: Array<{
    name: string;
    isRequired?: boolean;
    options?: string[];
  }>;
}

export interface Manifest {
  id: string;
  version?: string;
  name: string;
  description?: string;
  logo?: string;
  types?: string[];
  catalogs?: ManifestCatalog[];
  resources?: Array<string | { name: string; types?: string[]; idPrefixes?: string[] }>;
  idPrefixes?: string[];
  behaviorHints?: { configurable?: boolean; configurationRequired?: boolean };
  [key: string]: unknown;
}

export interface CatalogMetaPreview {
  id: string;
  type: string;
  name: string;
  poster?: string;
  background?: string;
  posterShape?: string;
  releaseInfo?: string;
  year?: number;
  imdbRating?: string;
  rating?: number;
  genres?: string[];
  description?: string;
}

export interface VideoEpisode {
  id: string;
  title?: string;
  name?: string;
  season?: number;
  episode?: number;
  released?: string;
  thumbnail?: string;
  overview?: string;
  streams?: Stream[];
}

export interface Meta {
  id: string;
  type: string;
  name: string;
  poster?: string;
  background?: string;
  logo?: string;
  releaseInfo?: string;
  year?: number;
  rating?: number;
  imdbRating?: string;
  genres?: string[];
  description?: string;
  cast?: string[];
  director?: string[] | string;
  runtime?: string;
  videos?: VideoEpisode[];
  trailerStreams?: Stream[];
  /** Demo-only: embedded streams (real addons serve streams separately). */
  streams?: Stream[];
}

export interface Stream {
  name?: string;
  title?: string;
  description?: string;
  url?: string;
  ytId?: string;
  infoHash?: string;
  fileIdx?: number;
  externalUrl?: string;
  behaviorHints?: {
    filename?: string;
    notWebReady?: boolean;
    bingeGroup?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface AddonSubtitle {
  id: string;
  lang?: string;
  url: string;
}

export interface InstalledAddon {
  /** Normalized manifest URL ending in /manifest.json (config path preserved). */
  manifestUrl: string;
  manifest: Manifest;
  enabled: boolean;
  installedAt: number;
}

export interface HomeRail {
  key: string;
  title: string;
  addonName: string;
  type: string;
  catalogId: string;
  metas: CatalogMetaPreview[];
  error?: string;
}
