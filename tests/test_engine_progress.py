"""Real measured worker progress, calibration persistence, and native failure boundaries."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import engine_lifecycle as lifecycle
import engine_progress as progress
import server

GIB = 1024 ** 3


class MeasuredProgressTests(unittest.TestCase):
    def test_observed_residency_becomes_real_measured_unit(self):
        dto = lifecycle.measured_from_worker_peak(5 * GIB, 8 * GIB)
        self.assertEqual(dto, {'kind': 'measured', 'completed': 5 * GIB, 'total': 8 * GIB, 'unit': 'resident_bytes', 'stageKey': 'loading_llm'})
        self.assertTrue(lifecycle.make_progress(**{k: dto[k] for k in ('kind', 'completed', 'total', 'unit', 'stageKey')}))

    def test_first_ever_load_has_observed_bytes_but_no_invented_percentage(self):
        dto = lifecycle.measured_from_worker_peak(5 * GIB, None)
        self.assertEqual(dto, {'kind': 'unknown', 'stageKey': 'loading_llm', 'observedBytes': 5 * GIB})
        self.assertNotIn('completed', dto)
        self.assertNotIn('total', dto)

    def test_no_measurement_is_unknown(self):
        for value in (None, -1, 0, float('nan'), float('inf'), True):
            dto = lifecycle.measured_from_worker_peak(value, 8 * GIB)
            self.assertEqual(dto, {'kind': 'unknown', 'stageKey': 'loading_llm'})

    def test_a_run_above_its_learned_peak_keeps_a_valid_measured_ratio(self):
        dto = lifecycle.measured_from_worker_peak(9 * GIB, 8 * GIB)
        self.assertEqual(dto['kind'], 'measured')
        self.assertEqual(dto['completed'], 9 * GIB)
        self.assertEqual(dto['total'], 9 * GIB)
        self.assertLessEqual(dto['completed'], dto['total'])

    def test_health_stages_remain_stages_not_percentages(self):
        dto = lifecycle.progress_from_native_health(503, {'init_stage': 'loading_llm'})
        self.assertEqual(dto['kind'], 'stages')
        self.assertNotIn('unit', dto)


class CalibrationStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'engine-peak-calibrations.json'
        self.store = progress.PeakCalibrationStore(self.path)
        self.key = progress.load_signature('A', [r'E:\runtime\AilaServer.exe', '--model', 'M'], {'AILA_Q4E_KV_STREAM': '1', 'UNRELATED_VAR': 'changes-every-run'})

    def tearDown(self):
        self.temp.cleanup()

    def test_signature_is_stable_and_ignores_unrelated_environment(self):
        other = progress.load_signature('A', [r'E:\runtime\AilaServer.exe', '--model', 'M'], {'AILA_Q4E_KV_STREAM': '1', 'UNRELATED_VAR': 'different'})
        self.assertEqual(self.key, other)
        changed = progress.load_signature('A', [r'E:\runtime\AilaServer.exe', '--model', 'M', '--context', '65536'], {'AILA_Q4E_KV_STREAM': '1'})
        self.assertNotEqual(self.key, changed)

    def test_success_is_learned_and_smaller_later_sample_does_not_erase_peak(self):
        self.assertIsNone(self.store.recall(self.key))
        self.assertTrue(self.store.record_success(self.key, 8 * GIB, 'A'))
        self.assertEqual(self.store.recall(self.key), 8 * GIB)
        self.assertTrue(self.store.record_success(self.key, 5 * GIB, 'A'))
        self.assertEqual(self.store.recall(self.key), 8 * GIB)
        self.assertEqual(json.loads(self.path.read_text(encoding='utf-8'))['version'], 1)
        self.assertTrue(self.store.record_success(self.key, 9 * GIB, 'A'))
        self.assertEqual(progress.PeakCalibrationStore(self.path).recall(self.key), 9 * GIB)

    def test_invalid_measurements_are_never_persisted(self):
        for value in (0, -5, None, '100', True, 1.5):
            self.assertFalse(self.store.record_success(self.key, value, 'A'))
        self.assertFalse(self.path.exists())

    def test_damaged_calibration_is_not_silently_clobbered(self):
        self.path.write_text('{broken', encoding='utf-8')
        self.assertIsNone(self.store.recall(self.key))
        self.assertFalse(self.store.record_success(self.key, 8 * GIB, 'A'))
        self.assertEqual(self.path.read_text(encoding='utf-8'), '{broken')

    @unittest.skipUnless(os.name == 'nt', 'Win32 process-memory observation')
    def test_win32_sampler_reads_actual_peak_residency_for_this_process(self):
        observed = progress.sample_process_tree_peak_bytes({os.getpid()})
        self.assertIsInstance(observed, int)
        self.assertGreater(observed, 0)

    @unittest.skipUnless(os.name == 'nt', 'Win32 process-memory observation')
    def test_unreadable_pids_do_not_fabricate_measurement(self):
        self.assertEqual(progress.sample_process_tree_peak_bytes({0, -1, 999999999}), 0)


class SupervisorIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.app = object.__new__(server.AppState)
        self.temp = tempfile.TemporaryDirectory()
        self.store = progress.PeakCalibrationStore(Path(self.temp.name) / 'calibrations.json')
        self.app.engine_progress = self.store
        self.key = progress.load_signature('A', ['AilaServer.exe', '--model', 'M'], {'AILA_Q4E_KV_STREAM': '1'})
        self.rec = {'pid': 1234, 'model_id': 'A', 'progress_sample': {'key': self.key, 'expected_peak_bytes': None, 'observed_peak_bytes': 0}}

    def tearDown(self):
        self.temp.cleanup()

    def test_loading_uses_sampled_peak_and_stays_unknown_without_baseline(self):
        with mock.patch.object(server.engine_progress, 'sample_process_tree_peak_bytes', return_value=5 * GIB), mock.patch.object(server, 'process_tree_pids', return_value={1234, 1235}):
            dto = self.app._engine_progress_sample(self.rec, 503, {'init_stage': 'loading_llm'})
        self.assertEqual(dto, {'kind': 'unknown', 'stageKey': 'loading_llm', 'observedBytes': 5 * GIB})
        self.assertEqual(self.rec['progress_sample']['observed_peak_bytes'], 5 * GIB)

    def test_loading_projects_real_peak_against_recalled_launch_baseline(self):
        self.rec['progress_sample']['expected_peak_bytes'] = 8 * GIB
        with mock.patch.object(server.engine_progress, 'sample_process_tree_peak_bytes', return_value=5 * GIB), mock.patch.object(server, 'process_tree_pids', return_value={1234}):
            dto = self.app._engine_progress_sample(self.rec, 503, {'init_stage': 'loading_llm'})
        self.assertEqual(dto, {'kind': 'measured', 'completed': 5 * GIB, 'total': 8 * GIB, 'unit': 'resident_bytes', 'stageKey': 'loading_llm'})

    def test_low_current_residency_cannot_lower_the_observed_high_water(self):
        self.rec['progress_sample']['observed_peak_bytes'] = 5 * GIB
        with mock.patch.object(server.engine_progress, 'sample_process_tree_peak_bytes', return_value=2 * GIB), mock.patch.object(server, 'process_tree_pids', return_value={1234}):
            dto = self.app._engine_progress_sample(self.rec, 503, {'init_stage': 'loading_llm'})
        self.assertEqual(dto['observedBytes'], 5 * GIB)

    def test_native_measured_counters_take_precedence_when_available(self):
        native = {'kind': 'measured', 'completed': 7, 'total': 10, 'unit': 'weight_bytes', 'stageKey': 'loading_llm'}
        with mock.patch.object(server.engine_lifecycle, 'progress_from_native_health', return_value=native), mock.patch.object(server.engine_progress, 'sample_process_tree_peak_bytes') as sample:
            self.assertIs(self.app._engine_progress_sample(self.rec, 503, {}), native)
        sample.assert_not_called()

    def test_ready_learns_peak_and_uses_native_ready_dto(self):
        with mock.patch.object(server.engine_progress, 'sample_process_tree_peak_bytes', return_value=8 * GIB), mock.patch.object(server, 'process_tree_pids', return_value={1234}):
            dto = self.app._complete_engine_progress(self.rec, 200, {'status': 'ok', 'init_stage': 'ready', 'healthy_workers': 1})
        self.assertEqual(dto['kind'], 'stages')
        self.assertEqual(dto['stageKey'], 'ready')
        self.assertEqual(self.store.recall(self.key), 8 * GIB)
        self.assertEqual(self.rec['progress_sample']['expected_peak_bytes'], 8 * GIB)

    def test_failed_exit_exposes_owned_native_error_not_unrelated_log_lines(self):
        log = Path(self.temp.name) / 'engine-process.log'
        log.write_text('normal startup\nAilaServer: Qwen4Exp host arena allocation failed: chunks=0 allocated=0.0 MiB\nAilaServer: err=MEM_LARGE_PAGES allocation failed: bytes=268435456 win32_error=1455\n', encoding='utf-8')
        rec = {'process_log': str(log), 'log_path': str(Path(self.temp.name) / 'missing.log')}
        detail = self.app._engine_failure_detail(rec)
        self.assertIn('MEM_LARGE_PAGES allocation failed', detail)
        self.assertIn('win32_error=1455', detail)
        self.assertLessEqual(len(detail), 600)
        self.assertNotIn('normal startup', detail)

    def test_failure_detail_is_bounded_and_empty_when_no_error_was_reported(self):
        log = Path(self.temp.name) / 'engine-process.log'
        log.write_text('AilaServer: normal startup\n' * 10000, encoding='utf-8')
        self.assertEqual(self.app._engine_failure_detail({'process_log': str(log)}), '')
        self.assertEqual(self.app._engine_failure_detail({'process_log': str(Path(self.temp.name) / 'missing')}), '')

if __name__ == '__main__':
    unittest.main()
