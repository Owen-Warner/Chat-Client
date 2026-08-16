8008: Registration endpoint was broken, but seems fixed. Now has same fails as 8012.
Failed Tests: C.M1, P.5, P.6, C.P1, C.P2, C.X2, V.5, W.12

8009: Rate limiting was overly strict and prevented any testing, but seems fixed. Now same errors as 8010.
Failed Tests: M.1, M.4, C.M1, R.6, P.5, P.6, C.P1, C.P2, X.3, C.X2, V.5

8010: Issues with message retrieval, ordering, and type handling.
Failed Tests: M.1, M.4, C.M1, R.6, P.5, P.6, C.P1, C.P2, X.3, C.X2, V.5

8011: Same as 8008 and 8012, but failed test W.9, which allows banned users to set state events.
Failed Tests: C.M1, P.5, P.6, C.P1, C.P2, C.X2, V.5, W.9, W.12

8012: Has some issues with various tests, but only ones that every server fails. Tests pass or fail both of them (8008 and 8012). Uncertain as to which is the bugged, and which is working. Fairly certain 8008 is bugged.
Failed Tests: C.M1, P.5, P.6, C.P1, C.P2, C.X2, V.5, W.12

8013: Has 8010 issues in addition to issues with power levels, syncing, and redaction. 
Failed Tests: M.1, M.4, M.5, M.6, M.7, M.8, M.9, C.M1, R.3, R.6, P.1, P.5, P.6, C.P1, C.P2, X.3, X.4, X.5, C.X2, S.3, S.4, V.5