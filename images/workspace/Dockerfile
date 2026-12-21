# syntax=docker/dockerfile:1
# 워크스페이스 이미지 — Coder 템플릿 전부가 쓴다(coder-templates/*/main.tf 의 image).
# 빌드·push: scripts/build-workspace-image.sh. 자세한 배경은 이 디렉터리의 README.md.
#
# 목적은 **워크스페이스 생성 속도**다. 예전에는 시작할 때마다 code-server 를 GitHub 에서 받아 설치하고,
# 처음 만들 때 Miniforge·Python 3.12·JupyterLab 을 받아 설치했다. 둘 다 이미지로 옮긴다.

# ⚠️ 바탕은 digest 로 고정한다. `ubuntu` 태그는 자주 다시 빌드돼, 태그로 두면 노드마다 다른 판이 남는다.
ARG BASE=codercom/enterprise-base:ubuntu@sha256:feefd9a4da419d69b98dce3bce6b9a36030f074b61b5e1bdb7239af1bff14e85
FROM ${BASE}

ARG CODE_SERVER_VERSION=4.139.1
ARG MINIFORGE_VERSION=26.7.2-0

LABEL org.opencontainers.image.title="lab-workspace" \
      org.opencontainers.image.description="resource-platform Coder workspace: enterprise-base + code-server + Miniforge(Python 3.12, JupyterLab) seed"

USER root

# code-server — 시스템에 설치한다. 컨테이너 파일시스템은 재시작마다 이미지로 돌아가므로 매번 설치할 필요가
# 없어진다. 확장·설정은 홈(~/.local/share/code-server)에 남는다.
RUN curl -fsSL -o /tmp/code-server.deb \
      "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server_${CODE_SERVER_VERSION}_amd64.deb" \
 && dpkg -i /tmp/code-server.deb \
 && rm -f /tmp/code-server.deb

# Miniforge 시드 — conda 는 홈에 있어야 한다(사용자가 설치한 torch 등이 재시작 뒤에도 남아야 한다).
# 그래서 이미지에는 "복사해 갈 원본" 만 두고, 첫 시작 때 템플릿이 홈으로 cp -a 한다.
# ⚠️ conda 는 설치 경로를 스크립트·shebang 에 박아 넣는다. 그래서 **최종 경로(/home/coder/miniforge3)에
#    설치한 뒤** 시드 위치로 옮긴다. 다른 경로에 설치하고 복사하면 conda·pip 이 깨진다.
# ⚠️ 설치와 이동을 한 RUN 에 둔다 — 나누면 옮기기 전 레이어가 남아 이미지가 두 배가 된다.
# Python 3.12 로 고정하는 이유: 바탕 이미지의 시스템 파이썬(3.14)은 아직 휠이 없는 연구 패키지가 많다.
RUN curl -fsSL -o /tmp/miniforge.sh \
      "https://github.com/conda-forge/miniforge/releases/download/${MINIFORGE_VERSION}/Miniforge3-${MINIFORGE_VERSION}-Linux-x86_64.sh" \
 && bash /tmp/miniforge.sh -b -p /home/coder/miniforge3 \
 && rm -f /tmp/miniforge.sh \
 && /home/coder/miniforge3/bin/conda install -y -n base python=3.12 jupyterlab \
 && /home/coder/miniforge3/bin/conda clean -afy \
 && mkdir -p /opt/lab-seed \
 && mv /home/coder/miniforge3 /opt/lab-seed/miniforge3 \
 && chown -R coder:coder /opt/lab-seed

USER coder
