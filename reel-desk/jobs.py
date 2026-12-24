"""Background job queues with progress and cancel. Jobs live in memory; results are saved to projects."""
import queue
import threading
import time
import uuid

import engine


class Jobs:
    def __init__(self):
        self.lock = threading.Lock()
        self.items = {}
        self.queues = {"render": queue.Queue(), "analysis": queue.Queue()}
        for lane, q in self.queues.items():
            threading.Thread(target=self._worker, args=(q,), name=f"reeldesk-{lane}", daemon=True).start()

    def submit(self, lane, project, kind, label, fn):
        job = {"id": uuid.uuid4().hex, "project": project, "kind": kind, "label": label, "status": "queued",
               "progress": 0.0, "error": None, "result": None, "created": time.time(), "_cancel": threading.Event(), "_fn": fn}
        with self.lock:
            self.items[job["id"]] = job
            self._trim()
        self.queues[lane].put(job["id"])
        return self.public(job)

    def _trim(self):
        done = [j for j in self.items.values() if j["status"] in ("done", "error", "cancelled")]
        for j in sorted(done, key=lambda j: j["created"])[:-300]:
            self.items.pop(j["id"], None)

    def _worker(self, q):
        while True:
            jid = q.get()
            with self.lock:
                job = self.items.get(jid)
                if not job or job["status"] != "queued":
                    continue
                job["status"] = "running"

            def progress(p, job=job):
                job["progress"] = round(max(job["progress"], min(1.0, p)), 3)
            try:
                result = job["_fn"](progress, job["_cancel"])
                with self.lock:
                    job.update(status="done", progress=1.0, result=result)
            except engine.Cancelled:
                with self.lock:
                    job.update(status="cancelled")
            except Exception as exc:  # reported to the UI; never crashes the worker
                with self.lock:
                    job.update(status="error", error=str(exc)[:600])

    def cancel(self, jid):
        with self.lock:
            job = self.items.get(jid)
            if not job:
                raise ValueError("Job not found.")
            job["_cancel"].set()
            if job["status"] == "queued":
                job["status"] = "cancelled"
            return self.public(job)

    def cancel_project(self, pid):
        with self.lock:
            for job in self.items.values():
                if job["project"] == pid and job["status"] in ("queued", "running"):
                    job["_cancel"].set()
                    if job["status"] == "queued":
                        job["status"] = "cancelled"

    def list(self, project=None):
        with self.lock:
            return [self.public(j) for j in sorted(self.items.values(), key=lambda j: j["created"])
                    if project is None or j["project"] == project]

    def busy(self, project, kind):
        with self.lock:
            return any(j["project"] == project and j["kind"] == kind and j["status"] in ("queued", "running")
                       for j in self.items.values())

    @staticmethod
    def public(job):
        return {k: v for k, v in job.items() if not k.startswith("_")}
