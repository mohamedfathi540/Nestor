FROM rust:1.90-bookworm AS sparrow-builder

WORKDIR /src

RUN apt-get update && apt-get install -y --no-install-recommends \
    git pkg-config cmake \
    && rm -rf /var/lib/apt/lists/*

ARG SPARROW_REF=main
RUN git clone --depth 1 --branch "${SPARROW_REF}" https://github.com/JeroenGar/sparrow.git /src/sparrow \
    && cd /src/sparrow \
    && cargo build --release --features=only_final_svg \
    && test -x /src/sparrow/target/release/sparrow

FROM python:3.11-slim

WORKDIR /app

# OpenCV headless minimal runtime libs
RUN apt-get update && apt-get install -y --no-install-recommends \
    libglib2.0-0 libgomp1 curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=sparrow-builder /src/sparrow/target/release/sparrow /usr/local/bin/sparrow
RUN chmod +x /usr/local/bin/sparrow

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app/ ./app/
COPY seed/ ./seed/

RUN mkdir -p /app/data

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8000/api/health || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
