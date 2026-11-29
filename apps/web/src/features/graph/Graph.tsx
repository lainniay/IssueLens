import type {
  Infer,
  Neighborhood,
  GraphEntityKey,
} from "@issuelens/api-client";
export function Graph({
  data,
  select,
}: {
  data: Infer<typeof Neighborhood>;
  select: (key: GraphEntityKey) => void;
}) {
  return (
    <section>
      <h3>快照关系</h3>
      <div className="nodes">
        {data.nodes.map((n) => (
          <button
            className="secondary"
            key={n.key}
            onClick={() => select(n.key)}
          >
            {n.label}
          </button>
        ))}
      </div>
      {data.edges.map((e) => (
        <p key={[e.from, e.to, e.relation, e.origin].join("|")}>
          <code>{e.from}</code> → {e.relation} → <code>{e.to}</code>
        </p>
      ))}
      {data.truncated && <small>已达到邻域显示上限</small>}
    </section>
  );
}
