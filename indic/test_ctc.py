from ctc import Word, ctc_words

BLANK = 9
VOCAB = ["▁नम", "स्ते", "▁मेरा", "▁नाम", "▁hi", "?", "?", "?", "?"]


def test_merges_repeats_drops_blanks_and_joins_pieces():
    # frames: नम नम स्ते _ _ मेरा मेरा _ नाम
    path = [0, 0, 1, BLANK, BLANK, 2, 2, BLANK, 3]
    words = ctc_words(path, VOCAB, BLANK, 0.08)
    assert [w.text for w in words] == ["नमस्ते", "मेरा", "नाम"]
    assert words[0] == Word("नमस्ते", 0.0, 0.24)
    assert (round(words[1].start, 2), round(words[1].end, 2)) == (0.4, 0.56)
    assert (round(words[2].start, 2), round(words[2].end, 2)) == (0.64, 0.72)


def test_repeated_token_separated_by_blank_counts_twice():
    words = ctc_words([4, BLANK, 4], VOCAB, BLANK, 0.08)
    assert [w.text for w in words] == ["hi", "hi"]


def test_silence_gives_no_words():
    assert ctc_words([BLANK] * 20, VOCAB, BLANK, 0.08) == []


def test_text_before_any_word_start_becomes_a_word():
    assert [w.text for w in ctc_words([1, 2], VOCAB, BLANK, 0.08)] == ["स्ते", "मेरा"]
