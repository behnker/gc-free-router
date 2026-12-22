import type { PageContent } from "./types";

export const content: PageContent = {
  title: "GC Free Router 2.3.1",
  tagline: "Free AI models through one local, OpenAI-compatible interface.",
  sections: [
    { id: "catalogue", heading: "37 models, 11 providers", body: "The catalogue lists 37 models across 11 providers.", factIds: ["F2"] },
    { id: "local", heading: "Runs on your machine", body: "It runs on your own machine and offers the OpenAI-compatible chat completions interface, so existing tools can point at it without changes.", factIds: ["F3"] },
    { id: "zero-cost", heading: "Zero cost by default", body: "Paid models are blocked unless you change the policy.\n\nIt stops using Cloudflare at 9,500 of Cloudflare's 10,000 free daily units.", factIds: ["F4", "F7"] },
    { id: "private", heading: "Private stays private", body: "Projects marked private are only ever sent to providers that do not train on the data they receive.", factIds: ["F5"] },
  ],
  callToAction: { label: "Read the quick start", href: "#catalogue" },
  palette: [
    { name: "Body text", foreground: "#e8eef7", background: "#0d1726" },
    { name: "Muted text", foreground: "#b1c0d1", background: "#0d1726" },
    { name: "Button label", foreground: "#08111a", background: "#d7b35d" },
  ],
};
