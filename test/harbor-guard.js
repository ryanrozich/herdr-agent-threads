// Every way the Harbor job could start gating a merge, as far as the two files that decide it
// say: the text of its workflow and the text of the queue's settings (.mergify.yml). Returns one
// sentence for each it finds. A queue condition it cannot read counts as found.

// A line without its YAML comment.
const bare = (line) => line.replace(/(^|\s)#.*$/, "");
const unquote = (s) => {
  const [, quote, inner] = /^(["'])(.*)\1$/.exec(s) ?? [];
  if (!quote) return s;
  return quote === '"' ? inner.replace(/\\\\/g, "\\") : inner;
};

export function gating(workflow, queue) {
  const found = [];
  const lines = workflow.split("\n").map(bare);
  if (lines.some((l) => /\bpull_request_target\b/.test(l))) found.push("the workflow has a pull_request_target trigger");

  // A check carries its job's name, or the job's id when it has none.
  const names = [];
  for (const l of lines.slice(lines.findIndex((l) => /^jobs:\s*$/.test(l)) + 1)) {
    const id = /^ {2}([\w-]+):/.exec(l)?.[1];
    const name = /^ {4}name:\s*(.*\S)/.exec(l)?.[1];
    if (id) names.push(id);
    else if (name) names[names.length - 1] = unquote(name);
  }
  if (names.includes("check")) found.push('a job is named "check"');

  for (const line of queue.split("\n").map(bare)) {
    if (!/(check|status)-success/.test(line)) continue;
    const item = unquote(/^\s*- (.*\S)/.exec(line)?.[1] ?? "");
    const [, key, op, value] = /^-?((?:check|status)-success)(~?=)(.+)$/.exec(item) ?? [];
    let matches = null;
    try {
      if (op === "=") matches = (name) => name === value;
      else if (op === "~=") matches = RegExp.prototype.test.bind(new RegExp(value, "u"));
    } catch {}
    if (!matches) found.push(`the queue has a condition the guard cannot read: ${line.trim()}`);
    else for (const name of names.filter(matches)) found.push(`the queue names the job "${name}" through ${key}${op}${value}`);
  }
  // The queue asks for the same check when it takes a pull request and when it merges one.
  return [...new Set(found)];
}
