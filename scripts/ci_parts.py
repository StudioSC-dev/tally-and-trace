"""Split the backend tests into parts and check what the parts ran (STU-1008).

``split`` prints the test files of one part. ``check`` reads each part's results,
writes passed, failed and skipped per part and in total, and fails unless every
needed job succeeded, no test failed and the parts ran exactly the tests a full
collection finds.
"""
import argparse
import json
import os
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from fnmatch import fnmatch
from pathlib import Path

SKIP_DIRS = {"venv", "node_modules", "build", "dist", "__pycache__"}
OUTCOMES = ("passed", "failed", "skipped")


def test_files(root):
    """Every file pytest would collect under ``root``, so a new one needs no list."""
    found = []
    for folder, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in SKIP_DIRS
                   and not os.path.exists(os.path.join(folder, d, "pyvenv.cfg"))]
        for name in files:
            if fnmatch(name, "test_*.py") or fnmatch(name, "*_test.py"):
                found.append(Path(folder, name).relative_to(root).as_posix())
    return sorted(found)


def split(root, parts, exclude=()):
    """Largest file first, each to the lightest part so far. Files stay whole."""
    sizes = {f: os.path.getsize(os.path.join(root, f))
             for f in test_files(root) if f not in exclude}
    loads = [0] * parts
    chosen = [[] for _ in range(parts)]
    for name in sorted(sizes, key=lambda f: (-sizes[f], f)):
        lightest = loads.index(min(loads))
        loads[lightest] += sizes[name]
        chosen[lightest].append(name)
    return [sorted(files) for files in chosen], loads


def backend_key(node_id):
    """A pytest node id in the form a JUnit report names the same test."""
    head, bracket, params = node_id.partition("[")
    names = head.split("::")
    names[0] = names[0].replace("/", ".")[: -len(".py")]
    names[-1] += bracket + params
    return ".".join(names[:-1]) + "::" + names[-1]


def backend_collection(folder):
    """The node ids of ``pytest --collect-only -q``: the lines before the first blank one."""
    path = next(iter(sorted(folder.rglob("collected.txt"))), None)
    if path is None:
        return None
    names = []
    for line in path.read_text().splitlines():
        if not line.strip():
            break
        if "::" in line:
            names.append(backend_key(line))
    return names


def backend_results(folder):
    """``{part: [(test, outcome), ...]}`` from the parts' JUnit files, one record per run of a test."""
    results = {}
    for path in folder.rglob("results-*.xml"):
        tests = results.setdefault(int(path.stem.split("-")[1]), [])
        failed_call = None
        for case in ET.parse(path).getroot().iter("testcase"):
            name = f"{case.get('classname')}::{case.get('name')}"
            failure, error = case.find("failure"), case.find("error")
            # pytest lists a test twice when its call fails and then its teardown errors:
            # that is one run. Any other repeat is a test that ran again, and is kept.
            if (name == failed_call and failure is None and error is not None
                    and error.get("message", "").startswith("failed on teardown")):
                failed_call = None
                continue
            failed_call = name if failure is not None else None
            if failure is not None or error is not None:
                outcome = "failed"
            elif case.find("skipped") is not None:
                outcome = "skipped"
            else:
                outcome = "passed"
            tests.append((name, outcome))
    return results


def e2e_tests(report):
    """``(name, status)`` for every test in a Playwright JSON report."""
    def walk(suite, titles):
        for spec in suite.get("specs", []):
            for test in spec["tests"]:
                name = " > ".join([test["projectName"], spec["file"], *titles, spec["title"]])
                yield name, test.get("status")
        for child in suite.get("suites", []):
            yield from walk(child, [*titles, child["title"]])

    for suite in report["suites"]:
        yield from walk(suite, [])


def e2e_collection(folder):
    path = next(iter(sorted(folder.rglob("e2e-list.json"))), None)
    if path is None:
        return None
    return [name for name, _ in e2e_tests(json.loads(path.read_text()))]


def e2e_results(folder):
    """``{part: [(test, outcome), ...]}``; an expected failure counts as passed, as Playwright reports it."""
    outcomes = {"expected": "passed", "flaky": "passed", "unexpected": "failed", "skipped": "skipped"}
    results = {}
    for path in folder.rglob("report.json"):
        report = json.loads(path.read_text())
        shard = (report.get("config") or {}).get("shard")
        if not shard:
            continue
        results.setdefault(shard["current"], []).extend(
            (name, outcomes[status]) for name, status in e2e_tests(report) if status in outcomes)
    return results


SUITES = {
    "backend": ("Backend", backend_collection, backend_results),
    "e2e": ("e2e", e2e_collection, e2e_results),
}


def check(suite, parts, folder, needs):
    """The report to print and the reasons to fail (none when all is well)."""
    title, collection, read_results = SUITES[suite]
    problems = [f"job {name} ended as {result!r}, not 'success'"
                for name, result in needs if result != "success"]
    collected = collection(folder)
    results = read_results(folder)

    rows = ["| Part | Passed | Failed | Skipped |", "| -- | -- | -- | -- |"]
    total = Counter()
    ran = Counter()
    for part in range(1, parts + 1):
        if part not in results:
            problems.append(f"part {part} has no results")
            rows.append(f"| {part} | no results | | |")
            continue
        counts = Counter(outcome for _, outcome in results[part])
        total.update(counts)
        ran.update(name for name, _ in results[part])
        rows.append(f"| {part} | " + " | ".join(str(counts[o]) for o in OUTCOMES) + " |")
    # Whatever the jobs say: a report left by an earlier attempt must not pass a rerun.
    if total["failed"]:
        problems.append(f"the reports hold {total['failed']} failed test(s)")
    rows.append("| **Total** | " + " | ".join(str(total[o]) for o in OUTCOMES) + " |")

    lines = [f"### {title} tests", "", *rows, ""]
    if collected is None:
        problems.append("the full collection is missing")
    else:
        expected = Counter(collected)
        missing = sorted((expected - ran).elements())
        extra = sorted((ran - expected).elements())
        lines.append(f"Full collection: {len(collected)}. Run by the parts: {sum(ran.values())}. "
                     f"Missing: {len(missing)}. Extra or run twice: {len(extra)}.")
        if not collected:
            problems.append("the full collection is empty")
        for label, names in (("not run by any part", missing), ("extra or run twice", extra)):
            if names:
                problems.append(f"{len(names)} test(s) {label}: " + "; ".join(names[:20]))
    lines.append("")
    lines += [f"- FAIL: {p}" for p in problems] or ["All parts passed and ran the full collection."]
    return "\n".join(lines) + "\n", problems


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    splitter = commands.add_parser("split")
    splitter.add_argument("--of", type=int, required=True)
    splitter.add_argument("--part", type=int, help="print only this part's files")
    splitter.add_argument("--root", default=".")
    splitter.add_argument("--exclude", action="append", default=[])
    checker = commands.add_parser("check")
    checker.add_argument("--suite", choices=SUITES, required=True)
    checker.add_argument("--parts", type=int, required=True)
    checker.add_argument("--dir", type=Path, required=True)
    checker.add_argument("--need", action="append", required=True, metavar="JOB=RESULT")
    args = parser.parse_args(argv)

    if args.command == "split":
        chosen, loads = split(args.root, args.of, set(args.exclude))
        if args.part is None:
            for number, (files, load) in enumerate(zip(chosen, loads), 1):
                print(f"# part {number}: {len(files)} files, {load} bytes")
                print("\n".join(files))
        elif not 1 <= args.part <= args.of or not chosen[args.part - 1]:
            # An empty list would make pytest run everything.
            sys.exit(f"part {args.part} of {args.of} has no test files")
        else:
            print("\n".join(chosen[args.part - 1]))
        return 0

    report, problems = check(args.suite, args.parts, args.dir, [n.split("=", 1) for n in args.need])
    print(report)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a") as handle:
            handle.write(report)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
