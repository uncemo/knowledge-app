-- What kind of file an entry's original is (image/jpeg, application/pdf, audio/m4a ...).
ALTER TABLE entries ADD COLUMN media_type text;
