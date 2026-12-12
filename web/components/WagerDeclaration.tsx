"use client";

export function WagerDeclaration({ adult, pending, onChange }: {
  adult: boolean;
  pending: boolean;
  onChange: (adult: boolean) => void;
}) {
  return <section aria-label="Age confirmation" className="wager-declaration">
    <h3>Online access · 18+</h3>
    <label>
      <input id="online-age" type="checkbox" checked={adult} disabled={pending}
        aria-describedby={!adult && !pending ? "online-age-warning" : undefined}
        onChange={(event) => onChange(event.target.checked)} />
      I confirm I am 18 or older
    </label>
    {!adult && !pending && <p id="online-age-warning" className="online-age-warning" role="alert">
      Check the 18+ box to create or join an online game.
    </p>}
    {(pending || adult) && <p role="status">{pending ? "Saving confirmation…" : "Age confirmation saved for this session."}</p>}
  </section>;
}
