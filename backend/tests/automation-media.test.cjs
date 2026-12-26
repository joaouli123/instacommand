const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mediaMessageAction,MEDIA_MESSAGE_REPLY,MEDIA_MESSAGE_TEXT}=require('../dist/services/automation-logic');

test('an audio or photo gets one request for text and the assistant stays in the conversation',()=>{
  assert.equal(mediaMessageAction({isComment:false,aiAnswers:true,askedRecently:false}),'ask');
  assert.equal(mediaMessageAction({isComment:false,aiAnswers:true,askedRecently:true}),'wait');
});
test('without an automatic assistant the media still goes to a person',()=>{
  assert.equal(mediaMessageAction({isComment:false,aiAnswers:false,askedRecently:false}),'handoff');
  assert.equal(mediaMessageAction({isComment:true,aiAnswers:true,askedRecently:false}),'handoff');
});
test('the fixed texts are the ones the webhook and the inbox use',()=>{
  assert.equal(MEDIA_MESSAGE_TEXT,'[Mensagem com mídia]');
  assert.match(MEDIA_MESSAGE_REPLY,/por escrito/);
});
