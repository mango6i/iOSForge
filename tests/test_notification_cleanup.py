import copy
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location('notification_cleanup', Path(__file__).resolve().parents[1] / '.github/scripts/cleanup.py')
c = importlib.util.module_from_spec(spec)
spec.loader.exec_module(c)
BOT = {'login': 'github-actions[bot]'}


class Api:
    def __init__(self, body=None, comments=None, state='open', user=None):
        self.issue = dict(number=1, title='MyApp 创建成功', body=body if body is not None else c.notification_hub_body(), user=user or BOT, state=state, comments=len(comments or []))
        self.comments = comments or []
        self.calls = []

    def request(self, method, path, payload=None, **kwargs):
        self.calls.append((method, path, payload))
        if method == 'GET':
            if path.startswith('/issues?'):
                return [copy.deepcopy(self.issue)]
            if path.startswith('/issues/1/comments?'):
                return copy.deepcopy(self.comments[:1] if 'per_page=1' in path and 'per_page=100' not in path else self.comments)
            if path == '/issues/1':
                self.issue['comments'] = len(self.comments)
                return copy.deepcopy(self.issue)
            if path.startswith('/actions/runs/'):
                return None
            if path.startswith('/issues/comments/'):
                return copy.deepcopy(next(x for x in self.comments if x['id'] == int(path.rsplit('/', 1)[1])))
        if method == 'PATCH' and path == '/issues/1':
            self.issue.update(payload)
            return copy.deepcopy(self.issue)
        if method == 'DELETE' and path.startswith('/issues/comments/'):
            self.comments = [x for x in self.comments if x['id'] != int(path.rsplit('/', 1)[1])]
            return None
        if method == 'POST' and path == '/issues/1/comments':
            comment = dict(id=len(self.comments)+1, user=BOT, body=payload['body'])
            self.comments.append(comment)
            return copy.deepcopy(comment)
        raise AssertionError((method, path, payload))


class NotificationCleanupTests(unittest.TestCase):
    def test_empty_bot_container_closes_and_stale_success_title_is_removed(self):
        api = Api()
        self.assertTrue(c.close_empty_notification_issue(api, 1))
        self.assertEqual(api.issue['state'], 'closed')
        self.assertNotIn('创建成功', api.issue['title'])
        self.assertEqual(api.issue['state_reason'], 'completed')

    def test_human_comments_and_active_results_are_preserved(self):
        for api in [Api(comments=[dict(id=3, user={'login': 'owner'}, body='Keep this discussion')]), Api(body=c.NOTIFICATION_MARKER + '\n<!-- iosforge-run:55 -->\nActive result'), Api(user={'login': 'owner'})]:
            with self.subTest(issue=api.issue):
                self.assertFalse(c.close_empty_notification_issue(api, 1))
                self.assertEqual(api.issue['state'], 'open')

    def test_deleted_build_result_is_scrubbed_then_container_is_closed(self):
        api = Api(body=c.NOTIFICATION_MARKER + '\n<!-- iosforge-run:55 -->\nMyApp success')
        with patch.object(c, 'daily_cleanup_log', return_value=({}, 'fixture')), patch.object(c, 'save_cleanup_log'):
            c.prune_build_notifications(api, 'main', {55})
        self.assertEqual(api.issue['body'], c.notification_hub_body())
        self.assertEqual(api.issue['state'], 'closed')

    def test_new_notification_has_actual_result_and_assigns_repository_owner(self):
        calls = []
        class Create:
            def request(self, method, path, payload=None):
                calls.append((method, path, payload))
                if method == 'GET':
                    return []
                return {'number': 7}
        self.assertEqual(c.notification_issue(Create(), 'MyApp 创建成功', '@owner\nActual result', 'owner'), (7, True))
        payload = calls[-1][2]
        self.assertEqual(payload['assignees'], ['owner'])
        self.assertEqual(payload['title'], 'MyApp 创建成功')
        self.assertIn('@owner', payload['body'])

    def test_closed_container_keeps_closed_without_reopened_mail(self):
        api = Api(state='closed')
        self.assertEqual(c.notification_issue(api, 'NewApp 创建成功', '@owner', 'owner'), (1, False))
        self.assertEqual(api.issue['title'], 'MyApp 创建成功')
        self.assertEqual(api.issue['state'], 'closed')

    def test_rerun_posts_new_result_once_even_after_old_cleanup_checkpoint(self):
        api = Api(body=c.NOTIFICATION_MARKER + '\n<!-- iosforge-run:55 -->\nOriginal result', state='closed')
        run = dict(id=55, status='completed', conclusion='success', path='.github/workflows/build.yml', run_attempt=2)
        manifests = {55: {"source": {"path": "sources/NewApp"}, "cleanup_pending": {"result": {"run_attempt": 1}}}}
        self.assertEqual(c.notify_builds(api, 'owner/Build', c.DEFAULT_CONFIG, [run], manifests), 1)
        self.assertEqual(api.issue['title'], 'NewApp 创建成功')
        self.assertEqual(c.notified_attempts(api, 1), {(55, 1), (55, 2)})
        self.assertEqual(c.notify_builds(api, 'owner/Build', c.DEFAULT_CONFIG, [run], manifests), 0)
        self.assertEqual([call for call in api.calls if call[0] == 'PATCH'],
                         [('PATCH', '/issues/1', {'title': 'NewApp 创建成功'})])

    def test_issues_forbidden_does_not_block_cleanup(self):
        class DisabledIssues:
            reason = "Issues disabled"

            def request(self, method, path, payload=None):
                raise c.ApiError(403, self.reason)
        api = DisabledIssues()
        self.assertEqual(c.prune_build_notifications(api, 'main'), 0)
        api.reason = "Secondary rate limit"
        with self.assertRaisesRegex(c.ApiError, "rate limit"):
            c.prune_build_notifications(api, 'main')


class CleanupCompletionTests(unittest.TestCase):
    commit = 'c' * 40
    project, output = 'sources/Demo', 'sources/Download/Demo.ipa'

    def setUp(self):
        self.api = Mock(repository='owner/Build')
        self.posted = {'id': 9, 'commit_id': self.commit, 'user': BOT}
        self.api.request.return_value = self.posted
        self.config = dict(c.DEFAULT_CONFIG, notify_via_github=False, notify_cleanup=True)
        self.paths = [self.project, self.output]
        self.result = c.CleanupResult(self.commit, self.paths, [5, 6], set(self.paths))
        self.manifests = {5: {}, 6: {'notify_via_github': False}}

    def send(self, result=None):
        return c.notify_cleanup(self.api, self.config, result or self.result, self.manifests, {5: 88, 6: 89})

    def test_old_preferences_and_independent_switches(self):
        self.assertTrue(c.validated_config(None)['notify_cleanup'])
        for flag in (False, True):
            self.assertIs(c.validated_config({'notify_via_github': flag})['notify_cleanup'], flag)
            explicit = c.validated_config({'notify_via_github': flag, 'notify_cleanup': not flag})
            self.assertIs(explicit['notify_cleanup'], not flag)
        self.assertFalse(c.validated_config({'notify_cleanup': 'false'})['notify_cleanup'])

    def test_one_summary_on_the_committed_batch_only(self):
        self.assertEqual(self.send(), 'posted')
        self.api.request.assert_called_once()
        method, path, payload = self.api.request.call_args.args
        self.assertEqual((method, path), ('POST', f'/commits/{self.commit}/comments'))
        body = payload['body']
        for expected in ['@owner', '自动清理完成', '#88', '构建记录 1 条', '源码目录 1 个', '产物 1 个', '北京时间']:
            self.assertIn(expected, body)
        self.assertNotIn('Demo', body)
        self.assertNotIn('#89', body)
        self.assertEqual(body.count('@'), 1)

    def test_no_message_for_empty_failed_or_silent_batches(self):
        self.assertFalse(self.send(self.result._replace(commit='')))
        self.assertFalse(self.send(c.CleanupResult(self.commit, [], [], set())))
        self.assertEqual(self.send(self.result._replace(deleted_run_ids=[6], notify_paths=set())), 'muted')
        self.config['notify_cleanup'] = False
        self.assertEqual(self.send(), 'disabled')
        self.api.request.assert_not_called()

    def test_preserved_files_are_not_reported_as_deleted(self):
        self.assertEqual(self.send(c.CleanupResult(self.commit, [], [5], set())), 'posted')
        self.assertIn('源码目录 0 个、产物 0 个', self.api.request.call_args.args[2]['body'])
        self.assertEqual(self.send(c.CleanupResult(self.commit, [self.output], [], {self.output})), 'posted')
        self.assertIn('构建记录 0 条、源码目录 0 个、产物 1 个', self.api.request.call_args.args[2]['body'])

    def test_ambiguous_response_checks_the_bot_comment_without_a_second_post(self):
        def request(method, path, data=None):
            if method == 'POST':
                self.posted.update(data)
                raise TimeoutError()
            return [self.posted]
        self.api.request.side_effect = request
        self.assertEqual(self.send(), 'posted')
        self.assertEqual([x.args[0] for x in self.api.request.call_args_list], ['POST', 'GET'])
        self.posted['user'] = {'login': 'other'}
        self.assertEqual(self.send(), 'unconfirmed')
        self.api.request.side_effect = c.ApiError(403, 'not allowed')
        self.assertEqual(self.send(), 'unconfirmed')

    def test_daily_journal_only_marks_the_latest_batch_for_this_check(self):
        log = {'entries': [{'cleanup_run_id': 7}, {'cleanup_run_id': 7}, {'cleanup_run_id': 8}]}
        with patch.object(c, 'daily_cleanup_log', return_value=(log, False)), patch.object(c, 'save_cleanup_log'):
            c.record_cleanup_check(self.api, 'main', 7, 'cleaned', notice_status='posted')
        self.assertEqual([item.get('cleanup_notice') for item in log['entries']], [None, 'posted', None])


if __name__ == '__main__':
    unittest.main()
