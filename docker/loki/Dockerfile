# syntax=docker/dockerfile:1
# REV-269: Loki for the `monitoring` profile of docker-compose.full.yml. The grafana/loki image holds the loki binary and
# nothing else (no shell, no wget), so a container healthcheck has nothing to run. This image adds busybox (a static binary,
# the one tool the healthcheck needs) and changes nothing else: same user (10001), same entrypoint, same /loki directory.
FROM busybox:1.37.0-musl AS tools

FROM grafana/loki:3.7.11
COPY --from=tools /bin/busybox /busybox
