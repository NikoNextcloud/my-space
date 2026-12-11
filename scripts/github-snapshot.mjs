import { writeFile } from "node:fs/promises";
import { projects } from "../projects.js";
import { publicGitHub, pullsPath, runsPath } from "../github-public.js";

function pick(object, fields) {
  return Object.fromEntries(fields.map((field) => [field, object[field]]));
}

function pull(pr) {
  return {
    ...pick(pr, ["number", "title", "html_url", "state", "draft", "merged_at", "updated_at"]),
    head: pick(pr.head, ["ref", "sha"]),
    base: pick(pr.base, ["ref"]),
  };
}

function commit(entry) {
  return {
    ...pick(entry, ["sha", "html_url"]),
    commit: {
      message: entry.commit.message.split("\n")[0],
      committer: { date: entry.commit.committer.date },
    },
  };
}

const repositories = new Map();
// The public owner index supplies repository visibility and default branches in one request.
for (let page = 1; ; page++) {
  const list = await publicGitHub(`/users/NikoNextcloud/repos?type=owner&per_page=100&page=${page}`);
  for (const repo of list) {
    if (repo.visibility === "public" && !repo.private) {
      repositories.set(repo.full_name.toLowerCase(), repo);
    }
  }
  if (list.length < 100) break;
}

const output = { version: 1, projects: {} };
// The catalog uses at most 46 core reads. Keep job reads below the hourly limit of 60.
let jobReadsRemaining = 10;
// Read each project in order to avoid concurrent bursts on the unauthenticated API.
for (const project of projects) {
  const repo = repositories.get(project.repo.toLowerCase());
  if (!repo) continue;

  const prefix = "/repos/" + repo.full_name;
  const branch = "&sha=" + encodeURIComponent(repo.default_branch);
  const commits = await publicGitHub(prefix + "/commits?per_page=8" + branch).catch((error) => {
    if (error.code === 409) return []; // GitHub returns 409 for empty repositories.
    throw error;
  });
  const pulls = await publicGitHub(prefix + pullsPath());
  const runs = commits.length
    ? await publicGitHub(prefix + runsPath(commits[0].sha))
    : { workflow_runs: [] };

  const tests = [];
  const inspected = new Set();
  for (const run of runs.workflow_runs) {
    if (!jobReadsRemaining) break;
    if (inspected.has(run.workflow_id)) continue;
    inspected.add(run.workflow_id);
    if (!/test|check|тест|quality|accessibility|^CI\b/i.test(run.name)) continue;

    jobReadsRemaining--;
    const { jobs } = await publicGitHub(
      `${prefix}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=30`,
    );
    for (const job of jobs) {
      for (const step of job.steps || []) {
        if (!/\btests?\b|тест/i.test(step.name) || /^Post /i.test(step.name)) continue;
        tests.push({
          ...pick(run, ["head_sha", "head_branch"]),
          ...pick(step, ["status", "conclusion"]),
          name: `Тест · ${run.name} / ${step.name}`,
          html_url: job.html_url,
          updated_at: step.completed_at ?? step.started_at ?? run.updated_at,
        });
      }
    }
  }

  output.projects[project.id] = {
    repo: pick(repo, ["full_name", "default_branch"]),
    commits: commits.map(commit),
    pulls: pulls.map(pull),
    tests,
    runs: {
      workflow_runs: runs.workflow_runs.map((run) =>
        pick(run, ["name", "workflow_id", "head_sha", "head_branch", "status", "conclusion", "html_url", "updated_at"]),
      ),
    },
  };
}
output.updatedAt = new Date().toISOString();
await writeFile(process.argv[2] || "github-status.json", JSON.stringify(output) + "\n");
console.log(`Collected GitHub data for ${Object.keys(output.projects).length} public projects.`);
