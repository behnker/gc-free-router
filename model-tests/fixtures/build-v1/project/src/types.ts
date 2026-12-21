// The shape of the page content. Given; the model does not change this file.

export interface Section {
  /** Lower-case id, used as the element id of the section, e.g. "features". */
  id: string;
  heading: string;
  /** Plain text. Paragraphs are separated by an empty line. */
  body: string;
  /** The ids of the facts this section states, e.g. ["F2", "F3"]. */
  factIds: string[];
}

export interface ColourPair {
  name: string;
  /** "#rrggbb" */
  foreground: string;
  /** "#rrggbb" */
  background: string;
}

export interface PageContent {
  /** The only h1 of the page. */
  title: string;
  tagline: string;
  /** At least three sections. */
  sections: Section[];
  callToAction: { label: string; href: string };
  /** The colour pairs the page uses for text. The page shows each with its contrast ratio. */
  palette: ColourPair[];
}

/** The contrast ratio of two "#rrggbb" colours from the Rust module, or null when it is not loaded. */
export type ContrastFn = (foreground: string, background: string) => number | null;

export interface AppProps {
  content: PageContent;
  contrast: ContrastFn;
}

export interface SceneHandle {
  dispose(): void;
}
