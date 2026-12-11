const api = "https://api.github.com";
let retryAt = 0;

export function pullsPath(page = 1) {
  return `/pulls?state=all&sort=updated&direction=desc&per_page=30&page=${page}`;
}

export function runsPath(sha) {
  return `/actions/runs?head_sha=${sha}&per_page=30`;
}

export async function publicGitHub(path) {
  if (Date.now() < retryAt) {
    throw new Error("Лимитът на GitHub API е достигнат. Опитай по-късно.");
  }
  const response = await fetch(api + path, {
    credentials: "omit",
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(15000),
  });
  const retryAfter = response.headers.get("retry-after");
  const remaining = response.headers.get("x-ratelimit-remaining");
  if (response.status === 429 || (response.status === 403 && (remaining === "0" || retryAfter))) {
    const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
    const wait = Number(retryAfter) * 1000;
    retryAt = Math.max(Date.now() + (wait || 60000), remaining === "0" ? reset : 0);
    throw new Error("Лимитът на GitHub API е достигнат. Опитай по-късно.");
  }
  if (!response.ok) {
    throw Object.assign(new Error(`GitHub върна HTTP ${response.status}.`), {
      code: response.status,
    });
  }
  return response.json();
}

export async function comparePublicPR(repo, number) {
  const prefix = "/repos/" + repo;
  const [pr, [main]] = await Promise.all([
    publicGitHub(prefix + "/pulls/" + number),
    publicGitHub(prefix + "/commits?per_page=1"),
  ]);
  if (![main?.sha, pr.head?.sha].every((sha) => /^[a-f0-9]{40}$/.test(sha))) {
    throw new Error("Липсват commit данни за сравнението.");
  }
  pr.base = { ...pr.base, sha: main.sha, ref: "основен клон" };
  const [data, checks] = await Promise.all([
    publicGitHub(prefix + "/compare/" + main.sha + "..." + pr.head.sha),
    publicGitHub(prefix + runsPath(pr.head.sha))
      .then((data) => ({ data }))
      .catch((error) => ({ error: error.message })),
  ]);
  return { data, pr, checks };
}
