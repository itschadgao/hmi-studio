"""Run the existing Python engine tests with scratch paths and bytecode disabled."""
import os
from pathlib import Path
import sys
import tempfile
import unittest

scratch = Path(__file__).resolve().parent / 'test-data'
scratch.mkdir(exist_ok=True)
tempfile.tempdir = str(scratch)
os.environ['HMI_STUDIO_DATA'] = str(scratch)
hmi = Path(__file__).resolve().parents[2] / 'hmi'
sys.path[0:0] = [str(hmi / 'tests'), str(hmi)]
load = unittest.defaultTestLoader.loadTestsFromNames([
    'test_plc_writes.CamEngineTests', 'test_plc_motion.MotionEngineTests', 'test_plc_sizing.SizingEngineTests',
    'test_plc_pid.PidEngineTests', 'test_plc_sequence.SequenceEngineTests', 'test_plc_timing.TimingEngineTests',
])
res = unittest.TextTestRunner(verbosity=2).run(load)
sys.exit(not res.wasSuccessful())
