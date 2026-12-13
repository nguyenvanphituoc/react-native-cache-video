import { checkNotes } from './notes.mjs';
import { ONLY_BEGIN, ONLY_END, checkOnlyScope } from './only-docs.mjs';
import { notesFiles, ONLY_STATEMENT, onlyDoc } from './self-test-fixtures.mjs';

export function runDocChecks(expect) {
  expect(
    'documents that state the default engine first',
    checkOnlyScope('doc', onlyDoc()),
    true
  );
  expect(
    'a document with no statement',
    checkOnlyScope('doc', '# Library\n\nText.\n'),
    false,
    'no statement between'
  );
  expect(
    'a document that claims a gain with no figure',
    checkOnlyScope(
      'doc',
      onlyDoc(`${ONLY_STATEMENT} The core is faster than the JavaScript proxy.`)
    ),
    false,
    'claims an improvement with no measured figure'
  );
  expect(
    'a document that claims a gain with a figure',
    checkOnlyScope(
      'doc',
      onlyDoc(
        `${ONLY_STATEMENT} The core answers in 40 ms where the JavaScript proxy answers in 90 ms, on an emulator.`
      )
    ),
    true
  );
  expect(
    'a document that claims a gain before the default engine',
    checkOnlyScope(
      'doc',
      `# Library\n\nThe core is faster than the proxy.\n\n${ONLY_BEGIN}\n${ONLY_STATEMENT}\n${ONLY_END}\n`
    ),
    false,
    'claim of improvement'
  );
  expect(
    'a document that leaves out the caveat',
    checkOnlyScope(
      'doc',
      onlyDoc(
        ONLY_STATEMENT.replace(
          'A provider with no `config` runs the Rust core; ',
          ''
        )
      )
    ),
    false,
    'provider default'
  );
  expect(
    'a document that says a provider with no config serves with the JavaScript proxy',
    checkOnlyScope(
      'doc',
      onlyDoc(
        ONLY_STATEMENT.replace(
          'runs the Rust core',
          'still serves with the JavaScript proxy'
        )
      )
    ),
    false,
    'provider default'
  );
  expect(
    'a document that leaves out cache.protect',
    checkOnlyScope(
      'doc',
      onlyDoc(ONLY_STATEMENT.replace('`cache.protect`', '`something`'))
    ),
    false,
    'cache.protect'
  );
  expect(
    'a document that leaves out what was not measured',
    checkOnlyScope(
      'doc',
      onlyDoc(ONLY_STATEMENT.replace('are not measured', 'are unknown'))
    ),
    false,
    'not measured'
  );
  expect(
    'a document that leaves out the oldest systems',
    checkOnlyScope(
      'doc',
      onlyDoc(
        ONLY_STATEMENT.replace(
          'The oldest supported systems and real phones',
          'Real phones'
        )
      )
    ),
    false,
    'oldest supported'
  );
  expect(
    'a document that leaves out a removed option',
    checkOnlyScope(
      'doc',
      onlyDoc(ONLY_STATEMENT.replace('`onEvict`', '`something`'))
    ),
    false,
    'onEvict'
  );
  expect(
    'a document that puts the removed options first',
    checkOnlyScope(
      'doc',
      onlyDoc(
        `These options are refused with OPTION_REMOVED. ${ONLY_STATEMENT}`
      )
    ),
    false,
    'before the default engine'
  );
  expect('notes that match', checkNotes(notesFiles('0.7.0', '0.7.0')), true);
  expect(
    'a changelog of another version',
    checkNotes(notesFiles('0.7.0', '0.5.3')),
    false,
    'package.json is'
  );
  expect(
    'a package of another version',
    checkNotes(notesFiles('0.5.3', '0.5.3')),
    false,
    'not 0.7.0'
  );
}
