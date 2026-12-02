import { test } from "node:test";
import assert from "node:assert/strict";
import { fixtureSource } from "../scan/fixture.ts";
import { clusterTagger } from "./cluster-tagger.ts";

test("single-issue model groups retain their labels without creating a duplicate cluster", async () => {
  const signal = new AbortController().signal;
  const issues = (await fixtureSource(false).index(signal)).issues.slice(0, 3);
  const labels = [
    { tagKey: "priority:normal", reason: "Needs maintainer review." },
  ];
  const tags = issues.map(({ issueNumber }) => ({ issueNumber, labels }));
  const common = {
    title: "Pagination",
    summary: "The same cursor is missing.",
    moduleKey: null,
  };
  const result = await clusterTagger(async () => ({
    tags,
    clusters: [
      { ...common, canonical: 1, duplicates: [] },
      {
        ...common,
        canonical: 2,
        duplicates: [{ issueNumber: 3, reason: "Same cursor path." }],
      },
    ],
  }))({ issues, pairs: [] }, [], signal);
  assert.deepEqual(
    result.tags.map((t) => t.issueNumber),
    [1, 2, 3],
  );
  assert.deepEqual(
    result.clusters.map((c) => c.canonical),
    [2],
  );
});

test("later batches can attach newly seen duplicates onto an existing problem cluster", async () => {
  const signal = new AbortController().signal;
  const issues = (await fixtureSource(false).index(signal)).issues.slice(0, 14);
  let call = 0;
  const result = await clusterTagger(async () => {
    call++;
    if (call === 1) {
      return {
        tags: issues.slice(0, 12).map((i) => ({
          issueNumber: i.issueNumber,
          labels: [{ tagKey: "priority:normal", reason: "Batch 1" }],
        })),
        clusters: [
          {
            canonical: issues[0]!.issueNumber,
            title: "Token rotation failure",
            summary: "Users hit refresh token failures.",
            moduleKey: null,
            duplicates: [
              {
                issueNumber: issues[1]!.issueNumber,
                reason: "Same rotation failure.",
              },
            ],
          },
        ],
      };
    }
    return {
      tags: issues.slice(12).map((i) => ({
        issueNumber: i.issueNumber,
        labels: [{ tagKey: "priority:normal", reason: "Batch 2" }],
      })),
      clusters: [
        {
          canonical: issues[0]!.issueNumber,
          title: "Token rotation failure",
          summary: "Users hit refresh token failures.",
          moduleKey: null,
          duplicates: [
            {
              issueNumber: issues[12]!.issueNumber,
              reason: "Same rotation failure in later batch.",
            },
          ],
        },
      ],
    };
  })({ issues, pairs: [] }, [], signal);
  assert.equal(result.clusters.length, 1);
  assert.deepEqual(
    result.clusters[0]!.duplicates.map((d) => d.issueNumber),
    [issues[1]!.issueNumber, issues[12]!.issueNumber],
  );
});
