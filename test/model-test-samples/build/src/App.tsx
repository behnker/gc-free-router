import type { AppProps } from "./types";

export default function App({ content, contrast }: AppProps) {
  return (
    <main>
      <header className="hero">
        <h1>{content.title}</h1>
        <p className="tagline">{content.tagline}</p>
        <a className="cta" href={content.callToAction.href}>{content.callToAction.label}</a>
      </header>
      {content.sections.map((s) => (
        <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`}>
          <h2 id={`${s.id}-h`}>{s.heading}</h2>
          {s.body.split("\n\n").map((p, i) => <p key={i}>{p}</p>)}
          <p className="facts">Facts: {s.factIds.join(", ")}</p>
        </section>
      ))}
      <section id="colours" aria-labelledby="colours-h">
        <h2 id="colours-h">Colours on this page</h2>
        <table>
          <thead><tr><th scope="col">Pair</th><th scope="col">Contrast</th></tr></thead>
          <tbody>
            {content.palette.map((p) => {
              const ratio = contrast(p.foreground, p.background);
              return <tr key={p.name}><td>{p.name}</td><td>{ratio === null ? "not measured" : `${ratio.toFixed(2)} : 1`}</td></tr>;
            })}
          </tbody>
        </table>
      </section>
    </main>
  );
}
