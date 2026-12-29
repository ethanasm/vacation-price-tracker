import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatTripFormSeed, defaultTripFormSeed, getChatTripForm, setChatTripForm } from '../chat-trip-form';

const TODAY = '2027-05-01';

test('the plain form leaves tomorrow and returns a week later', () => {
  assert.deepEqual(defaultTripFormSeed(TODAY), {
    name: '',
    origin: '',
    destination: '',
    departDate: '2027-05-02',
    returnDate: '2027-05-09',
    adults: '1',
  });
  assert.deepEqual(chatTripFormSeed({}, TODAY), defaultTripFormSeed(TODAY));
});

test('keeps everything the user already told the assistant', () => {
  assert.deepEqual(
    chatTripFormSeed(
      {
        name: ' Hawaii ',
        origin_airport: 'sfo',
        destination_code: 'HNL',
        depart_date: '2027-06-10',
        return_date: '2027-06-14',
        adults: 2,
      },
      TODAY,
    ),
    { name: 'Hawaii', origin: 'SFO', destination: 'HNL', departDate: '2027-06-10', returnDate: '2027-06-14', adults: '2' },
  );
});

test('a departure alone puts the return a week after it', () => {
  assert.equal(chatTripFormSeed({ depart_date: '2027-06-10' }, TODAY).returnDate, '2027-06-17');
  // 2028-04-24 is the last bookable day, so there is no room for a return.
  const last = chatTripFormSeed({ depart_date: '2028-04-24' }, TODAY);
  assert.deepEqual([last.departDate, last.returnDate], ['2028-04-24', '']);
});

test('drops values the form could not hold', () => {
  const seed = chatTripFormSeed(
    {
      name: 42,
      origin_airport: 'San Francisco',
      destination_code: null,
      depart_date: '2027-02-30',
      return_date: '2020-01-01',
      adults: 12,
    },
    TODAY,
  );
  assert.deepEqual(seed, defaultTripFormSeed(TODAY));
  assert.equal(chatTripFormSeed({ name: 'x'.repeat(150) }, TODAY).name.length, 100);
  assert.equal(chatTripFormSeed({ depart_date: '2027-04-30' }, TODAY).departDate, '2027-05-02');
});

test('hands the chat form to the modal', () => {
  assert.equal(getChatTripForm(), null);
  const form = { prefilled: { name: 'Hawaii' }, submit: async () => undefined };
  setChatTripForm(form);
  assert.equal(getChatTripForm(), form);
});
