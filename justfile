image := "registry.connormonahan.net/cmoney"
git_hash := `git rev-parse --short HEAD`
git_commit_time := `git log -1 --format=%cI`

setup:
    pnpm install --frozen-lockfile

test:
    pnpm run typecheck
    pnpm run lint
    pnpm run test

build:
    docker build --build-arg GIT_SHA={{ git_hash }} --build-arg GIT_COMMIT_TIME={{ git_commit_time }} -t {{ image }}:{{ git_hash }} -t {{ image }}:latest .

docker-push tag=git_hash: build
    docker push {{ image }}:{{ tag }}

docker-push-latest: (docker-push "latest")

watchtower-update:
    curl --fail --show-error -s -X POST \
        -H "Authorization: Bearer $WATCHTOWER_TOKEN" \
        "https://dockge.connormonahan.net/watchtower/v1/update?container=cmoney"

deploy-watchtower: docker-push-latest watchtower-update

status:
    ssh nas "cd /opt/stacks/cmoney && docker compose ps"

logs:
    ssh nas "cd /opt/stacks/cmoney && docker compose logs -f"
