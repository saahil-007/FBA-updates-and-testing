"""
Entry point for Hugging Face Spaces (Gradio SDK).
Mounts the production FastAPI application so all existing REST endpoints,
authentication, database queries, and WebSocket streams (/ws/recognize)
function unchanged at the root URL with 16 GB of RAM.
"""
import os
import gradio as gr
import spaces
from main import app as fastapi_app

# Dummy decorated function to satisfy ZeroGPU requirement in Gradio spaces
@spaces.GPU
def dummy_gpu_fn():
    pass

# Create a lightweight status dashboard on /status for Hugging Face Spaces healthcheck
with gr.Blocks(title="FBA Biometric Engine") as demo:
    gr.Markdown("# 🎓 Face-Based Attendance (FBA) Backend")
    gr.Markdown(
        "**Status**: Active & Online\n\n"
        "This Space powers the FBA React frontend via high-speed WebSockets and FastAPI.\n\n"
        "* Memory Allocation: **16 GB RAM**\n"
        "* SOTA Model: **SCRFD (det_10g) + ArcFace (w600k_r50)**\n"
        "* Healthcheck: `GET /health`\n"
    )

# Mount Gradio onto /status so ALL root API and WebSocket routes remain at /
app = gr.mount_gradio_app(fastapi_app, demo, path="/status")

if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 7860))
    uvicorn.run(app, host="0.0.0.0", port=port)
