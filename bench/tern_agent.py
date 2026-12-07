"""Harbor adapter for Tern (Terminal-Bench 2.0).

Tern runs inside the task container as an installed agent, so read, edit and bash act on it directly
(little-coder does the opposite: it runs outside and proxies one shell tool). Checked against Harbor
0.28.0.

- install(): uploads a Node 24 Linux build from the host (TERN_NODE_TARBALL, a .tar.gz from
  nodejs.org) and unpacks it, so a trial needs no network or package manager; without the tarball it
  downloads TERN_NODE_VERSION from nodejs.org instead.
- configure(): uploads Tern's src/ and package.json. Tern has no runtime dependencies.
- run(): starts the CLI. Every TERN_* variable on the host is passed through, so the model endpoint
  (TERN_BASE_URL, e.g. http://host.docker.internal:8080/v1 for a llama.cpp server on the host) and the
  budget (TERN_TIME_LIMIT, TERN_CONTEXT_LIMIT) are set per job. Logs go to /logs/agent/tern.

    TERN_NODE_TARBALL=/mnt/e/tern-local/node/node-v24.23.0-linux-x64.tar.gz \
    TERN_BASE_URL=http://host.docker.internal:8080/v1 TERN_TIME_LIMIT=840 \
    harbor run -d terminal-bench@2.0 -i <task> \
      --agent bench.tern_agent:TernAgent -m local/qwen3.5-9b -o bench/runs -n 1   # with PYTHONPATH=<repo>
"""
from __future__ import annotations

import json
import os
import shlex
from pathlib import Path

from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REPO = Path(__file__).resolve().parents[1]
LOG_DIR = "/logs/agent/tern"
NODE = "/opt/tern-node/bin/node"


class TernAgent(BaseInstalledAgent):
    @staticmethod
    def name() -> str:
        return "tern"

    def version(self) -> str:
        return json.loads((REPO / "package.json").read_text()).get("version", "unknown")

    def get_version_command(self) -> str | None:
        return f"{NODE} --version"

    async def install(self, environment: BaseEnvironment) -> None:
        tarball = os.environ.get("TERN_NODE_TARBALL")
        if tarball:
            await environment.upload_file(tarball, "/tmp/tern-node.tar.gz")
            await self.exec_as_root(
                environment,
                command=f"mkdir -p /opt/tern-node && tar -xzf /tmp/tern-node.tar.gz -C /opt/tern-node --strip-components=1 && rm /tmp/tern-node.tar.gz && {NODE} --version",
            )
            return
        version = os.environ.get("TERN_NODE_VERSION")
        if not version:
            raise ValueError("set TERN_NODE_TARBALL (preferred) or TERN_NODE_VERSION")
        await self.ensure_system_dependencies(environment, ("curl", "ca-certificates"))
        await self.exec_as_root(
            environment,
            command=(
                "set -e; mkdir -p /opt/tern-node; "
                f"curl -fsSL https://nodejs.org/dist/v{version}/node-v{version}-linux-x64.tar.gz | tar -xz -C /opt/tern-node --strip-components=1; "
                f"{NODE} --version"
            ),
        )

    async def configure(self, environment: BaseEnvironment) -> None:
        await self.exec_as_root(environment, command="mkdir -p /opt/tern && chmod 755 /opt/tern")
        await environment.upload_dir(REPO / "src", "/opt/tern/src")
        await environment.upload_file(REPO / "package.json", "/opt/tern/package.json")

    @with_prompt_template
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        if not self.model_name:
            raise ValueError("pass --model, e.g. local/qwen3.5-9b or openrouter/<slug>")
        model = self.model_name
        for prefix in ("openrouter/", "local/"):
            model = model.removeprefix(prefix)
        env = {k: v for k, v in os.environ.items() if k.startswith("TERN_") and k not in ("TERN_NODE_TARBALL", "TERN_CONFIG")}
        for key in ("OPENROUTER_API_KEY", "GROQ_API_KEY", "GEMINI_API_KEY", "NVIDIA_API_KEY"):
            if os.environ.get(key):
                env[key] = os.environ[key]
        limits = "".join(
            f"--{flag} {shlex.quote(env.pop(var))} "
            for var, flag in (("TERN_TIME_LIMIT", "time-limit"), ("TERN_TOKEN_LIMIT", "token-limit"), ("TERN_CONTEXT_LIMIT", "context-limit"))
            if var in env
        )
        await self.exec_as_agent(
            environment,
            command=(
                f"{NODE} --experimental-strip-types --disable-warning=ExperimentalWarning /opt/tern/src/cli.ts "
                f"--model {shlex.quote(model)} --yes --max-turns 60 --log-dir {LOG_DIR} {limits}"
                f"{shlex.quote(instruction)} 2>&1 | tee /logs/agent/tern.txt"
            ),
            env=env,
        )

    def populate_context_post_run(self, context: AgentContext) -> None:
        # result.json has turns, tokens, repairs and every done claim. Joined later with the verifier's
        # reward to count false-done: an accepted claim on a trial whose tests failed.
        result = self.logs_dir / "tern" / "result.json"
        if not result.exists():
            return
        data = json.loads(result.read_text())
        context.metadata = {
            "tern_version": self.version(),
            "status": data.get("status"),
            "turns": data.get("turns"),
            "usage": data.get("usage"),
            "repairs": data.get("repairs"),
            "bad_calls": data.get("badCalls"),
            "claims": data.get("claims", []),
        }
