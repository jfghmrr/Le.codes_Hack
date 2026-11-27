"""Entry point: `uvicorn worker:app`. The implementation lives in movelogic_cv."""

import logging

from movelogic_cv.api import create_app

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
app = create_app()
