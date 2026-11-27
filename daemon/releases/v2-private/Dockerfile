# Context contains the two qualified Linux executables and their SHA256SUMS.
# Runtime libraries come from the same locked Debian userland as the compiler.
ARG TOOLCHAIN
FROM ${TOOLCHAIN} AS binaries
ARG SOURCE_DATE_EPOCH
WORKDIR /artifacts
COPY lotusd lotus-cli SHA256SUMS ./
RUN sha256sum -c SHA256SUMS \
    && install -Dm755 lotusd /runtime/usr/local/bin/lotusd \
    && install -Dm755 lotus-cli /runtime/usr/local/bin/lotus-cli \
    && ldd ./lotusd > /tmp/libs \
    && ldd ./lotus-cli >> /tmp/libs \
    && ! grep -q 'not found' /tmp/libs \
    && awk '/=> \/|^[[:space:]]*\// {for (i=1;i<=NF;i++) if ($i ~ /^\//) print $i}' /tmp/libs \
       | sort -u > /tmp/dependencies \
    && while read -r lib; do \
           dir=$(cd "$(dirname "$lib")" && pwd -P); \
           install -Dm755 "$lib" "/runtime$dir/$(basename "$lib")" || exit 1; \
       done < /tmp/dependencies \
    && install -d -m700 -o 65534 -g 65534 /runtime/data/lotus \
    && find /runtime -exec touch -h -d "@${SOURCE_DATE_EPOCH}" {} +
FROM debian@sha256:a3bba7dc7dbcc1f37c2856c51fc9a7fac96608f50cb87b1b4e4d8b8c85ae988e
COPY --from=binaries /runtime/ /
USER 65534:65534
ENTRYPOINT ["/usr/local/bin/lotusd"]
CMD ["-datadir=/data/lotus"]
