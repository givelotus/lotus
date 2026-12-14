import jetbrains.buildServer.configs.kotlin.*

version = "2026.2"

object LotusSource : VcsRoot({
    id("LotusSource")
    name = "Lotus main"
    type = "jetbrains.git"
    param("url", "https://github.com/givelotus/lotus.git")
    param("branch", "refs/heads/main")
    param("authMethod", "ANONYMOUS")
})

val sourceLayout = BuildType {
    id("SourceLayout")
    name = "Lotus daemon source layout (pilot)"
    description = "Manual parallel run of the public daemon-source-layout workflow."

    vcs {
        root(LotusSource)
        checkoutMode = CheckoutMode.ON_AGENT
        cleanCheckout = true
    }

    requirements {
        equals("teamcity.agent.jvm.os.name", "Linux")
    }

    failureConditions {
        executionTimeoutMin = 15
    }

    steps {
        step {
            name = "Check daemon source routing"
            type = "simpleRunner"
            param("use.custom.script", "true")
            param("script.content", """
                #!/usr/bin/env bash
                set -euo pipefail

                image=python:3.13-bookworm@sha256:ee1a30c36c5cf43df939eb664489fb167e1bbe07cd884ea694054f6aff4dd9d9
                docker run --rm --network none --read-only \
                    --cpus=1 --memory=768m --tmpfs /tmp:rw,nosuid,nodev,size=384m \
                    --user "${'$'}(id -u):${'$'}(id -g)" -e HOME=/tmp -e PYTHONDONTWRITEBYTECODE=1 \
                    --mount "type=bind,source=${'$'}PWD,target=/src,readonly" \
                    "${'$'}image" sh -ec '
                        cp -R /src /tmp/workspace
                        cd /tmp/workspace
                        python3 -m unittest discover -s daemon/scripts/tests -p test_daemon_sources.py -v
                        python3 -m unittest discover -s daemon/scripts/tests -p test_lotus_git.py -v
                        python3 daemon/scripts/daemon_sources.py plan all --json >/tmp/source-plan.json
                    '
            """.trimIndent())
        }
    }
}

project {
    vcsRoot(LotusSource)
    buildType(sourceLayout)
}
