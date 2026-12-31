FROM python:3.12-slim
WORKDIR /app
COPY pyproject.toml ./
RUN pip install --no-cache-dir -e .
COPY src ./src
COPY alembic.ini ./
EXPOSE 8100
CMD ["uvicorn", "studio_engine.main:app", "--host", "0.0.0.0", "--port", "8100", "--proxy-headers"]
